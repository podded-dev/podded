"""The README says which machines Podded runs on. These tests keep it in step with install.sh: an
earlier README claimed x86_64 only, long after the installer handled arm64 (#157).
"""
import os
import re
import unittest

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
README = os.path.join(REPO, "README.md")
INSTALL_SH = os.path.join(REPO, "installer", "install.sh")

# install.sh dispatches on the CPU in exactly one place, to pick the helm build to download, and
# dies there for anything else. So the architectures helm is fetched for are the architectures the
# installer runs on, and the README may not claim fewer.
HELM_ARCH_CASE = re.compile(r'case "\$\(uname -m\)" in(.*?)\besac\b', re.S)
CASE_ARM = re.compile(r"^\s*([\w|]+)\)", re.M)


def read(path):
    with open(path) as f:
        return f.read()


def helm_architecture_aliases(install_sh):
    """The alias sets of install.sh's CPU case: [{"x86_64", "amd64"}, {"aarch64", "arm64"}].

    None if install.sh no longer dispatches on the CPU there, which the caller reports rather
    than quietly passing.
    """
    block = HELM_ARCH_CASE.search(install_sh)
    if block is None:
        return None
    arms = CASE_ARM.findall(block.group(1))
    return [set(arm.split("|")) for arm in arms if arm != "*"]


class Readme(unittest.TestCase):
    def test_it_names_every_architecture_the_installer_runs_on(self):
        families = helm_architecture_aliases(read(INSTALL_SH))
        self.assertIsNotNone(
            families,
            "install.sh no longer picks the helm build with `case \"$(uname -m)\"`; point this "
            "test at whatever decides the supported CPUs now",
        )
        self.assertGreaterEqual(len(families), 2, "install.sh should run on amd64 and arm64")
        readme = read(README)
        for aliases in families:
            with self.subTest(sorted(aliases)):
                named = [a for a in aliases if re.search(rf"\b{re.escape(a)}\b", readme)]
                self.assertTrue(
                    named,
                    f"the README names none of {sorted(aliases)}, which the installer runs on",
                )


if __name__ == "__main__":
    unittest.main()
