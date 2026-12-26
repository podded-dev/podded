"""The containers' own log files, as the kubelet keeps them on the machine (`/var/log/pods`, #154).

Standard library only, used by audit_log.py. One `Reader` follows one container (for example `squid`) of
the pods of one namespace (the egress proxy's): each of those pods has its folder,
`<namespace>_<pod>_<uid>/<container>/`, holding `<restarts>.log` and, once the kubelet rotated it,
`<restarts>.log.<YYYYMMDD-HHMMSS>` (the newest) and `….gz` (older ones). Each line is
`<time> <stdout|stderr> <F|P> <text>`, the time being when the runtime got the line (RFC 3339, UTC, up to
nanoseconds).

Files on the machine, not `kubectl logs`: what a container wrote is read even after it restarted, or after
the agent did, for as long as the kubelet keeps it. The reader keeps, per container, where it stopped (the
file, by its inode and its first line, and how far in) and the time of the last line read, so no line is
read twice and none is skipped while it is still on disk. When what it had not read yet is gone (the file
was rotated away, or the pod removed, before it got there), it says so: a gap, never a silent hole.
"""
import collections
import datetime
import gzip
import logging
import re

log = logging.getLogger("private-ai-agent")

# `0.log`, `0.log.20261222-101010` or `0.log.20261222-101010.gz`; never `….tmp`, being written.
_FILE = re.compile(r"(?P<restarts>\d+)\.log(?:\.(?P<rotated>\d{8}-\d{6}(?:\.\d+)?)(?P<gz>\.gz)?)?")
_TIME = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z")

Result = collections.namedtuple("Result", "lines gaps state containers")
Result.__doc__ = """What one read found. `lines`: [(kubelet time, text)], the new lines of every container,
each container's in order. `gaps`: [{"stream", "since", "until"}], a stretch of a container's log gone
before it was read: after the line of time `since`, before the one of time `until` (None: the container's
log is gone altogether). `state`: where each container was read up to, for the next read (JSON).
`containers`: how many containers' logs were found."""


def nanoseconds(time):
    """A kubelet time (RFC 3339, UTC, up to nanoseconds) as nanoseconds since the epoch, comparable."""
    whole, _, fraction = time.rstrip("Z").partition(".")
    seconds = datetime.datetime.strptime(whole, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=datetime.timezone.utc)
    return int(seconds.timestamp()) * 10 ** 9 + int(fraction.ljust(9, "0") or 0)


def _order(path):
    found = _FILE.fullmatch(path.name)
    # Within one run of the container its rotated files come first, oldest first, then the one written.
    return int(found["restarts"]), found["rotated"] is None, found["rotated"] or ""


def _files(folder):
    """The log files of one container, oldest first."""
    return sorted((path for path in folder.iterdir() if _FILE.fullmatch(path.name)), key=_order)


def _open(path):
    return gzip.open(path, "rb") if path.name.endswith(".gz") else open(path, "rb")


def _parse(raw):
    """(time, tag, text) of a kubelet line, or None."""
    parts = raw.decode("utf-8", "replace").rstrip("\n").split(" ", 3)
    if len(parts) < 3 or not _TIME.fullmatch(parts[0]) or parts[2] not in ("F", "P"):
        return None
    return parts[0], parts[2], parts[3] if len(parts) == 4 else ""


def _first_time(path):
    """The time of a file's first line, which names the file across a rename or a compression."""
    try:
        with _open(path) as handle:
            parsed = _parse(handle.readline())
    except (OSError, EOFError):
        return None
    return parsed[0] if parsed else None


class Reader:
    def __init__(self, root, namespace, container):
        self.root = root
        self.namespace = namespace
        self.container = container

    def read(self, state):
        """The lines written since `state` (a previous Result's, or None: read everything there is)."""
        known = dict((state or {}).get("streams", {}))
        lines, gaps, streams = [], [], {}
        try:
            folders = sorted(path for path in self.root.glob(f"{self.namespace}_*/{self.container}")
                             if path.is_dir())
        except OSError as error:
            log.warning("could not list the logs in %s: %s", self.root, error.__class__.__name__)
            folders = []
        for folder in folders:
            name = f"{folder.parent.name}/{self.container}"
            try:
                found, gap, streams[name] = self._read_stream(folder, known.get(name))
            except OSError as error:
                # Kept as it was: tried again on the next read.
                log.warning("could not read the log of %s: %s", name, error.__class__.__name__)
                if name in known:
                    streams[name] = known[name]
                continue
            if gap:
                gaps.append({"stream": name, **gap})
            lines.extend(found)
        for name in sorted(set(known) - set(streams)):
            # The pod was removed: whatever it wrote after the last read is gone with its folder.
            gaps.append({"stream": name, "since": known[name]["until"], "until": None})
        return Result(lines, gaps, {"streams": streams}, len(folders))

    def _read_stream(self, folder, cursor):
        """(lines, gap or None, the new cursor) of one container's folder, from `cursor` (None: all)."""
        files = _files(folder)
        start, offset, gap, lost = 0, None, None, False
        after = None
        if cursor is not None:
            start, offset = self._find(files, cursor)
            after = nanoseconds(cursor["until"]) if cursor["until"] else None
            if start is None:
                start, offset, lost = 0, None, True
        lines, last = [], dict(cursor or {"until": None})
        for index in range(start, len(files)):
            path = files[index]
            # Only the file the last read stopped in may hold lines read already: from where it stopped,
            # or, found again by its first line (compressed since), past them by their time. When it is
            # gone, every file is read past them by their time.
            skip_until = after if lost or (index == start and offset is None) else None
            read, consumed = self._read_file(path, offset if index == start else None, skip_until)
            lines.extend(read)
            stat = path.stat()
            last = {"until": read[-1][0] if read else last["until"], "ino": stat.st_ino,
                    "first": _first_time(path), "offset": None if path.name.endswith(".gz") else consumed}
        if not files:
            last = dict(cursor or {"until": None, "ino": None, "first": None, "offset": None})
        if lost:
            # The file the last read stopped in is gone: what it held after that read is lost.
            gap = {"since": cursor["until"], "until": lines[0][0] if lines else None}
        return lines, gap, last

    @staticmethod
    def _find(files, cursor):
        """(index, offset) of the file `cursor` stopped in: by inode while it is not compressed, the same
        file still (a rename keeps it), else by its first line; (None, None) when it is gone."""
        for index, path in enumerate(files):
            stat = path.stat()
            if (stat.st_ino == cursor.get("ino") and cursor.get("offset") is not None
                    and not path.name.endswith(".gz") and stat.st_size >= cursor["offset"]
                    and (cursor.get("first") is None or _first_time(path) == cursor["first"])):
                return index, cursor["offset"]
        if cursor.get("first"):
            for index, path in enumerate(files):
                if _first_time(path) == cursor["first"]:
                    return index, None
        return None, None

    @staticmethod
    def _read_file(path, offset, skip_until):
        """([(time, text)] of the complete lines of `path` from byte `offset`, or from the start skipping
        those up to `skip_until` nanoseconds), and the offset after the last complete line. A line the
        runtime split (`P`, over 16 KiB) is joined to the rest of it."""
        lines, partial = [], None
        with _open(path) as handle:
            if offset:
                handle.seek(offset)
            consumed = done = offset or 0
            for raw in handle:
                if not raw.endswith(b"\n"):
                    break  # still being written: read on the next read
                consumed += len(raw)
                parsed = _parse(raw)
                if parsed is None:
                    continue
                time, tag, text = parsed
                if tag == "P":
                    partial = (partial[0], partial[1] + text) if partial else (time, text)
                    continue
                if partial:
                    time, text, partial = partial[0], partial[1] + text, None
                done = consumed  # the next read starts after a whole line, never inside a split one
                if skip_until is not None and nanoseconds(time) <= skip_until:
                    continue
                lines.append((time, text))
        return lines, done
