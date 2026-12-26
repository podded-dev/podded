"""The machine key (#286, ADR 16): the machine's own age key pair, made once on the machine and never
replaced, whose public half the agent reports for an administrator to confirm in the dashboard.

Run: python3 -m unittest discover -s agent   (from the repository root)
"""
import io
import json
import os
import shutil
import stat
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

import machine_key
import private_ai_agent as agent
from test_agent import ApplyTestCase, fixture

# Taken before any test replaces it (AgentTestCase reports no machine key).
REAL_MACHINE_KEY = agent.Agent.machine_key

API = Path(__file__).resolve().parent.parent / "contract" / "api"
REPORTED = json.loads((API / "status-request-ok-workspaces-with-machine-key.json").read_text())["machine_key"]
# Real recipients (made with age-keygen, their private halves thrown away), handed out in this order by
# the fake age-keygen: each key it makes is a new one.
RECIPIENTS = [REPORTED["recipient"],
              "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
              "age1lfs6vna3qn7kyyj6436nqpf3l2qvd3c05dhn6tcuaqhz6q0cm4vsrvw9cy"]
# What the fake writes as the private half: it must never show up anywhere but in the key file.
PRIVATE_MARK = "PRIVATE-HALF-do-not-leak"

# Behaves like age-keygen 1.1 where the agent relies on it: `-o FILE` makes a new pair in FILE (0600,
# refusing a file that exists), `-y FILE` prints the recipient of the identity in FILE and fails on a
# file that holds none. Each call is logged with its arguments. FAKE_AGE_ALSO_WRITES makes `-o` also
# write a key there first, as another process making the key at the same moment would.
FAKE_AGE_KEYGEN = f"""#!/usr/bin/env python3
import os, sys
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, "calls.log"), "a") as log:
    log.write(" ".join(sys.argv[1:]) + "\\n")
recipients = {RECIPIENTS!r}
def new_key(path):
    counter = os.path.join(here, "made")
    made = int(open(counter).read()) if os.path.exists(counter) else 0
    open(counter, "w").write(str(made + 1))
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as out:
        out.write("# public key: " + recipients[made] + "\\n{PRIVATE_MARK}-" + str(made) + "\\n")
    print("Public key: " + recipients[made], file=sys.stderr)
if sys.argv[1] == "-o":
    if os.environ.get("FAKE_AGE_ALSO_WRITES"):
        new_key(os.environ["FAKE_AGE_ALSO_WRITES"])
    try:
        new_key(sys.argv[2])
    except FileExistsError:
        sys.exit("age-keygen: error: failed to open output file: file exists")
elif sys.argv[1] == "-y":
    for line in open(sys.argv[2]):
        if line.startswith("# public key: "):
            print(line.split(": ")[1].strip())
            sys.exit(0)
    sys.exit("age-keygen: error: failed to parse input")
"""


class KeygenTestCase(unittest.TestCase):
    """An /etc/private-ai of its own and the fake age-keygen."""

    def setUp(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root)
        self.etc = root / "etc"
        self.bin = root / "bin"
        self.bin.mkdir()
        self.keygen = self.bin / "age-keygen"
        self.keygen.write_text(FAKE_AGE_KEYGEN)
        self.keygen.chmod(0o755)

    def key_file(self):
        return self.etc / "machine.key"

    def keygen_calls(self):
        log = self.bin / "calls.log"
        return log.read_text().splitlines() if log.exists() else []


class FingerprintTest(unittest.TestCase):
    def test_the_fingerprint_is_the_one_the_dashboard_computes_for_the_same_recipient(self):
        self.assertEqual(machine_key.fingerprint(REPORTED["recipient"]), REPORTED["fingerprint"])

    def test_every_recipient_has_its_own(self):
        other = "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x"
        self.assertEqual(machine_key.fingerprint(other), "54fa 1757 4a45 eec0 713a ade2 33ce e992")


class EnsureTest(KeygenTestCase):
    def test_the_first_time_the_pair_is_made_next_to_the_agent_key_for_root_only(self):
        recipient = machine_key.ensure(self.etc, str(self.keygen))
        self.assertEqual(recipient, RECIPIENTS[0])
        self.assertEqual(stat.S_IMODE(self.key_file().stat().st_mode), 0o600)
        self.assertIn(PRIVATE_MARK, self.key_file().read_text())
        self.assertEqual(sorted(p.name for p in self.etc.iterdir()), ["machine.key"])

    def test_a_restart_or_an_update_keeps_the_key(self):
        first = machine_key.ensure(self.etc, str(self.keygen))
        before = self.key_file().read_bytes()
        self.assertEqual(machine_key.ensure(self.etc, str(self.keygen)), first)
        self.assertEqual(self.key_file().read_bytes(), before)
        self.assertEqual([call.split()[0] for call in self.keygen_calls()], ["-o", "-y", "-y"])

    def test_a_key_made_meanwhile_by_another_process_is_the_one_kept(self):
        os.environ["FAKE_AGE_ALSO_WRITES"] = str(self.key_file())
        self.addCleanup(os.environ.pop, "FAKE_AGE_ALSO_WRITES")
        self.etc.mkdir()
        self.assertEqual(machine_key.ensure(self.etc, str(self.keygen)), RECIPIENTS[0])
        self.assertEqual(sorted(p.name for p in self.etc.iterdir()), ["machine.key"])

    def test_a_key_that_cannot_be_read_is_never_replaced(self):
        self.etc.mkdir()
        self.key_file().write_text("half a key\n")
        with self.assertRaises(machine_key.MachineKeyError) as raised:
            machine_key.ensure(self.etc, str(self.keygen))
        self.assertEqual(self.key_file().read_text(), "half a key\n")
        self.assertNotIn("-o", [call.split()[0] for call in self.keygen_calls()])
        self.assertNotIn("half a key", str(raised.exception))

    def test_without_age_keygen_no_key_is_made_and_the_reason_says_so(self):
        with self.assertRaises(machine_key.MachineKeyError) as raised:
            machine_key.ensure(self.etc, str(self.bin / "missing"))
        self.assertIn("age-keygen", str(raised.exception))
        self.assertFalse(self.key_file().exists())

    def test_a_key_readable_by_others_is_made_root_only_again(self):
        machine_key.ensure(self.etc, str(self.keygen))
        self.key_file().chmod(0o644)
        machine_key.ensure(self.etc, str(self.keygen))
        self.assertEqual(stat.S_IMODE(self.key_file().stat().st_mode), 0o600)

    def test_the_private_half_is_never_on_a_command_line_or_in_what_comes_back(self):
        recipient = machine_key.ensure(self.etc, str(self.keygen))
        self.assertNotIn(PRIVATE_MARK, recipient)
        self.assertNotIn(PRIVATE_MARK, "\n".join(self.keygen_calls()))


class StatusReportTest(KeygenTestCase, ApplyTestCase):
    """What the agent tells the dashboard (Contract 2 `machine_key`): the public half, never the key."""

    def setUp(self):
        ApplyTestCase.setUp(self)
        KeygenTestCase.setUp(self)
        # AgentTestCase reports no machine key, so the other tests' reports stay the fixtures': the
        # real one is what is under test here.
        patcher = mock.patch.object(agent.Agent, "machine_key", REAL_MACHINE_KEY)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = mock.patch.dict(os.environ, {"PRIVATE_AI_AGE_KEYGEN": str(self.keygen)})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.etc = self.cfg.etc_dir
        self.cfg.mode = "workspaces"
        self.seed_state(4)

    def report(self, a=None):
        (a or agent.Agent(self.cfg)).report_status("ok")
        return self.statuses()[-1]

    def test_a_workspace_machine_makes_its_key_when_it_starts_and_reports_its_public_half(self):
        self.assertFalse(self.key_file().exists())
        self.assertEqual(self.report(), fixture("status-request-ok-workspaces-with-machine-key.json"))
        self.assertTrue(self.key_file().exists())

    def test_a_restarted_agent_reports_the_same_key(self):
        first = self.report()["machine_key"]
        self.assertEqual(self.report(agent.Agent(self.cfg))["machine_key"], first)

    def test_the_private_half_is_in_no_report_and_no_log(self):
        self.report()
        self.assertNotIn(PRIVATE_MARK, json.dumps([r["body"] for r in self.dashboard.requests]))
        self.assertNotIn(PRIVATE_MARK, "\n".join(self.logs))

    def test_a_key_that_cannot_be_made_is_logged_once_and_the_reports_still_go_out(self):
        os.environ["PRIVATE_AI_AGE_KEYGEN"] = str(self.bin / "missing")
        a = agent.Agent(self.cfg)
        self.assertNotIn("machine_key", self.report(a))
        self.assertNotIn("machine_key", self.report(a))
        self.assertEqual(len([line for line in self.logs if "machine key" in line]), 1)
        os.environ["PRIVATE_AI_AGE_KEYGEN"] = str(self.keygen)  # age installed since: made at once
        self.assertEqual(self.report(a)["machine_key"]["recipient"], RECIPIENTS[0])

    def test_age_removed_later_leaves_the_key_and_only_the_machine_key_out_of_the_reports(self):
        self.report()
        before = self.key_file().read_bytes()
        os.environ["PRIVATE_AI_AGE_KEYGEN"] = str(self.bin / "missing")
        body = self.report(agent.Agent(self.cfg))  # restarted after age was removed
        self.assertEqual(body, fixture("status-request-ok-workspaces.json"))
        self.assertEqual(self.key_file().read_bytes(), before)
        self.assertEqual(len([line for line in self.logs if "machine key" in line]), 1)

    def test_a_chat_machine_has_none(self):
        self.cfg.mode = "chat"
        self.assertNotIn("machine_key", self.report())
        self.assertFalse(self.key_file().exists())


class MachineKeyCommandTest(KeygenTestCase):
    """`machine-key`: what an administrator runs on the machine to compare with the dashboard."""

    def run_command(self, keygen=None):
        env = {"PRIVATE_AI_ETC": str(self.etc), "PRIVATE_AI_AGE_KEYGEN": str(keygen or self.keygen)}
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env), redirect_stdout(out), redirect_stderr(err):
            code = agent.main(["machine-key"])
        return code, out.getvalue(), err.getvalue()

    def test_prints_the_fingerprint_and_the_public_key_making_the_key_if_there_is_none(self):
        code, out, _ = self.run_command()
        self.assertEqual(code, 0)
        self.assertIn(f"Fingerprint: {REPORTED['fingerprint']}\n", out)
        self.assertIn(f"Public key:  {REPORTED['recipient']}\n", out)
        self.assertTrue(self.key_file().exists())

    def test_prints_the_same_key_again_and_never_the_private_half(self):
        first = self.run_command()[1]
        self.assertEqual(self.run_command()[1], first)
        self.assertNotIn(PRIVATE_MARK, first)

    def test_says_why_when_there_is_no_key(self):
        code, out, err = self.run_command(keygen=self.bin / "missing")
        self.assertEqual((code, out), (1, ""))
        self.assertIn("age-keygen", err)


@unittest.skipUnless(shutil.which("age-keygen"), "age is not installed here (the agent's CI installs it)")
class RealAgeKeygenTest(unittest.TestCase):
    """The same promises with the real tool (Ubuntu's `age` package)."""

    def test_makes_a_root_only_key_once_and_reads_back_its_recipient(self):
        etc = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, etc)
        recipient = machine_key.ensure(etc)
        self.assertRegex(recipient, machine_key.RECIPIENT_PATTERN)
        self.assertEqual(stat.S_IMODE((etc / "machine.key").stat().st_mode), 0o600)
        self.assertEqual(machine_key.ensure(etc), recipient)


if __name__ == "__main__":
    unittest.main()
