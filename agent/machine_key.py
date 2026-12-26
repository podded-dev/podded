"""The machine key (#286, ADR 16): this machine's own age key pair.

Secrets entered in the dashboard are sealed in the browser to its public half (the age recipient), so
only this machine can open them. The pair is made here with `age-keygen` the first time the agent
needs it and kept in /etc/private-ai/machine.key, root only, next to the agent key. It is never
replaced: a new key means every secret sealed to the old one has to be entered again, and the
dashboard holds it as pending until an administrator confirms it.

The private half is never read by this code: `age-keygen` writes it and derives the recipient from
it, and `age -d -i` opens what is sealed to it (#287). Only the recipient, its fingerprint and what a
sealed secret holds leave this module.
"""
import hashlib
import os
import re
import subprocess
from pathlib import Path

KEY_FILE = "machine.key"
# The public half as age-keygen prints it (Contract 2 `machine_key`).
RECIPIENT_PATTERN = re.compile(r"age1[02-9ac-hj-np-z]{58}")
KEYGEN_TIMEOUT_SECONDS = 30
OPEN_TIMEOUT_SECONDS = 30


class MachineKeyError(Exception):
    """The machine key could not be made or read. The message is ours, never age-keygen's output."""


def ensure(etc_dir, keygen="age-keygen"):
    """The recipient of this machine's key, made first when there is none. An existing key is never
    replaced, whatever it holds: one that cannot be read raises MachineKeyError and stays where it is.
    Raises MachineKeyError when the key cannot be made or read."""
    path = Path(etc_dir) / KEY_FILE
    if not path.exists():
        _make(path, keygen)
    try:
        # Root only, even after someone loosened it by hand: changing the mode replaces nothing.
        if path.stat().st_mode & 0o077:
            os.chmod(path, 0o600)
    except OSError as error:
        raise MachineKeyError(f"could not read the machine key: {error.__class__.__name__}") from None
    return _recipient(path, keygen)


def _run(command):
    try:
        return subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True,
                              timeout=KEYGEN_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise MachineKeyError(f"could not run age-keygen: {error.__class__.__name__}") from None


def _make(path, keygen):
    """Make the pair in a file of its own, then give it the final name only if that name is still
    free: a key never replaces another, and a half-written one never gets the name. age-keygen writes
    the file itself, 0600."""
    path.parent.mkdir(parents=True, exist_ok=True)
    new = path.with_name(f".{path.name}.{os.getpid()}.new")
    new.unlink(missing_ok=True)
    try:
        if _run([keygen, "-o", str(new)]).returncode != 0:
            raise MachineKeyError("age-keygen could not make the machine key")
        os.chmod(new, 0o600)
        try:
            os.link(new, path)
        except FileExistsError:
            pass  # made meanwhile by another process (the agent and install.sh): that one is kept
    except OSError as error:
        raise MachineKeyError(f"could not save the machine key: {error.__class__.__name__}") from None
    finally:
        new.unlink(missing_ok=True)


def _recipient(path, keygen):
    """The public half of the key in `path`, as age-keygen derives it."""
    result = _run([keygen, "-y", str(path)])
    recipient = result.stdout.decode("ascii", "replace").strip()
    if result.returncode != 0 or RECIPIENT_PATTERN.fullmatch(recipient) is None:
        raise MachineKeyError(f"the machine key in {path} cannot be read: it is kept, never replaced")
    return recipient


def open_sealed(etc_dir, ciphertext, age="age"):
    """What `ciphertext` (age's ASCII armor) holds, opened with this machine's key by `age -d -i`:
    the ciphertext on stdin and the plaintext on stdout, so a secret is never in a command's
    arguments. Raises MachineKeyError when it does not open (sealed to another key, changed, or no
    `age`); the message is ours, never age's output."""
    command = [age, "-d", "-i", str(Path(etc_dir) / KEY_FILE)]
    try:
        result = subprocess.run(command, input=ciphertext.encode("ascii"), capture_output=True,
                                timeout=OPEN_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise MachineKeyError(f"could not run age: {error.__class__.__name__}") from None
    if result.returncode != 0:
        raise MachineKeyError("age could not open the sealed secret with the machine key")
    return result.stdout


def fingerprint(recipient):
    """What a person compares (ADR 16): the first 32 hex characters of the SHA-256 of the recipient's
    text, in 8 groups of 4. The dashboard computes the same from the reported recipient."""
    digest = hashlib.sha256(recipient.encode("ascii")).hexdigest()[:32]
    return " ".join(digest[i:i + 4] for i in range(0, len(digest), 4))
