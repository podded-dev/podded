"""Tests for pod_logs: the containers' log files as the kubelet keeps them on the machine (/var/log/pods).

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import gzip
import os
import tempfile
import unittest
from pathlib import Path

import pod_logs


def kubelet_line(time, message, stream="stdout", tag="F"):
    return f"{time} {stream} {tag} {message}\n"


class ReaderTest(unittest.TestCase):
    """One source: a container of the pods of one namespace, such as the egress proxy's `squid`."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(lambda: __import__("shutil").rmtree(self.root))
        self.reader = pod_logs.Reader(self.root, "private-ai-egress", "squid")
        self.state = None

    def folder(self, pod="egress-proxy-7d9f-abcde", uid="0b1c"):
        path = self.root / f"private-ai-egress_{pod}_{uid}" / "squid"
        path.mkdir(parents=True, exist_ok=True)
        return path

    def log(self, *lines, file="0.log", pod="egress-proxy-7d9f-abcde", uid="0b1c"):
        """Append `lines` ((kubelet time, message) pairs) to a container's log file, as the runtime does."""
        with open(self.folder(pod, uid) / file, "a") as handle:
            for time, message in lines:
                handle.write(kubelet_line(time, message))

    def read(self):
        result = self.reader.read(self.state)
        self.state = result.state
        return result

    def messages(self):
        return [message for _, message in self.read().lines]

    def test_each_line_is_read_once_with_the_kubelet_time(self):
        self.log(("2026-12-22T10:00:00.000000001Z", "first"), ("2026-12-22T10:00:01.5Z", "second"))
        result = self.read()
        self.assertEqual(result.lines, [("2026-12-22T10:00:00.000000001Z", "first"),
                                        ("2026-12-22T10:00:01.5Z", "second")])
        self.assertEqual(result.gaps, [])
        self.assertEqual(self.messages(), [])
        self.log(("2026-12-22T10:00:02Z", "third"))
        self.assertEqual(self.messages(), ["third"])

    def test_a_reader_with_the_last_state_goes_on_where_the_last_one_stopped(self):
        """The agent restarted: its state file is all it has."""
        self.log(("2026-12-22T10:00:00Z", "first"))
        self.read()
        self.log(("2026-12-22T10:00:01Z", "second"))
        self.reader = pod_logs.Reader(self.root, "private-ai-egress", "squid")
        self.assertEqual(self.messages(), ["second"])

    def test_a_rotated_file_is_read_to_its_end_then_the_new_one(self):
        self.log(("2026-12-22T10:00:00Z", "first"))
        self.read()
        self.log(("2026-12-22T10:00:01Z", "second"))
        folder = self.folder()
        (folder / "0.log").rename(folder / "0.log.20261222-100002")
        self.log(("2026-12-22T10:00:03Z", "third"))
        self.assertEqual(self.messages(), ["second", "third"])
        self.assertEqual(self.read().gaps, [])

    def test_a_file_compressed_before_it_was_read_to_its_end_is_read_past_what_was_read(self):
        self.log(("2026-12-22T10:00:00Z", "first"))
        self.read()
        self.log(("2026-12-22T10:00:01Z", "second"))
        folder = self.folder()
        with gzip.open(folder / "0.log.20261222-100002.gz", "wb") as handle:
            handle.write((folder / "0.log").read_bytes())
        (folder / "0.log").unlink()
        (folder / "0.log.20261222-100005").write_text(kubelet_line("2026-12-22T10:00:03Z", "third"))
        self.log(("2026-12-22T10:00:06Z", "fourth"))
        self.assertEqual(self.messages(), ["second", "third", "fourth"])
        self.assertEqual(self.read().gaps, [])

    def test_the_container_before_a_restart_is_read_to_its_end_then_the_new_one(self):
        self.log(("2026-12-22T10:00:00Z", "first"))
        self.read()
        self.log(("2026-12-22T10:00:01Z", "last words"))
        self.log(("2026-12-22T10:00:05Z", "started again"), file="1.log")
        self.assertEqual(self.messages(), ["last words", "started again"])

    def test_lines_rotated_away_before_they_were_read_are_a_gap(self):
        """The agent was down long enough for the kubelet to rotate the file past what it keeps."""
        self.log(("2026-12-22T10:00:00Z", "first"))
        self.read()
        self.log(("2026-12-22T10:00:01Z", "lost"))
        (self.folder() / "0.log").unlink()
        (self.folder() / "0.log.20261222-110000").write_text(kubelet_line("2026-12-22T10:59:00Z", "kept"))
        self.log(("2026-12-22T11:00:01Z", "new"))
        result = self.read()
        self.assertEqual([text for _, text in result.lines], ["kept", "new"])
        self.assertEqual(result.gaps, [{"stream": "private-ai-egress_egress-proxy-7d9f-abcde_0b1c/squid",
                                        "since": "2026-12-22T10:00:00Z", "until": "2026-12-22T10:59:00Z"}])
        self.assertEqual(self.read().gaps, [])

    def test_a_removed_pod_is_a_gap_after_its_last_line_read_and_a_new_one_is_read_from_its_start(self):
        """A rollout: the old proxy pod's folder goes with it, whatever it wrote after the last read."""
        self.log(("2026-12-22T10:00:00Z", "old"))
        self.read()
        __import__("shutil").rmtree(self.folder().parent)
        self.log(("2026-12-22T10:00:30Z", "new"), pod="egress-proxy-7d9f-fghij", uid="9e8d")
        result = self.read()
        self.assertEqual([text for _, text in result.lines], ["new"])
        self.assertEqual(result.gaps, [{"stream": "private-ai-egress_egress-proxy-7d9f-abcde_0b1c/squid",
                                        "since": "2026-12-22T10:00:00Z", "until": None}])
        self.assertEqual(result.containers, 1)
        self.assertEqual(self.read().gaps, [])

    def test_only_this_namespace_and_container_are_read(self):
        other = self.root / "private-ai-egress-other_x_1" / "squid"
        other.mkdir(parents=True)
        (other / "0.log").write_text(kubelet_line("2026-12-22T10:00:00Z", "another namespace"))
        sidecar = self.root / "private-ai-egress_egress-proxy-7d9f-abcde_0b1c" / "init"
        sidecar.mkdir(parents=True)
        (sidecar / "0.log").write_text(kubelet_line("2026-12-22T10:00:00Z", "another container"))
        self.log(("2026-12-22T10:00:01Z", "ours"))
        self.assertEqual(self.messages(), ["ours"])

    def test_a_line_split_by_the_runtime_is_joined_and_one_being_written_waits(self):
        with open(self.folder() / "0.log", "a") as handle:
            handle.write(kubelet_line("2026-12-22T10:00:00Z", "a long ", tag="P"))
        self.assertEqual(self.messages(), [])
        with open(self.folder() / "0.log", "a") as handle:
            handle.write(kubelet_line("2026-12-22T10:00:00.1Z", "line", tag="F"))
            handle.write("2026-12-22T10:00:01Z stdout F not finish")
        self.assertEqual(self.messages(), ["a long line"])
        with open(self.folder() / "0.log", "a") as handle:
            handle.write("ed\n")
        self.assertEqual(self.messages(), ["not finished"])

    def test_no_folder_is_no_line_and_no_stream(self):
        result = pod_logs.Reader(self.root / "missing", "private-ai-egress", "squid").read(None)
        self.assertEqual((result.lines, result.gaps, result.containers), ([], [], 0))


if __name__ == "__main__":
    unittest.main()
