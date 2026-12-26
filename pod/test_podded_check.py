"""podded-check (pod/base/podded-check, #308): what it says from what it found. Its probing (the egress
proxy, the broker's certificate, the trust variables, the host) runs in pod/tests/smoke.py, from a
pod's SSH session.

Run: python3 -m unittest discover -s pod   (from the repository root)
"""
import importlib.machinery
import importlib.util
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True  # a __pycache__ in base/ would be part of its image


def load(path, name):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    loader.exec_module(module)
    return module


check = load(HERE / "base" / "podded-check", "podded_check")

HOST = "api.example.com"
BUNDLE = "/home/dev/.pod/trust.pem"


def found(**changes):
    """What podded-check finds for a bound host that works, with `changes`."""
    facts = {"host": HOST, "secrets": ["STRIPE_KEY", "SENTRY_TOKEN"], "proxy": {"status": 200},
             "broker": True, "trust": {name: ("ok", BUNDLE) for name in check.TRUST_VARIABLES},
             "bundle": {"path": BUNDLE, "exists": True, "authorities": True},
             "upstream": {"status": 404, "broker_text": None}}
    facts.update(changes)
    return facts


def said(facts):
    lines, works = check.diagnose(facts)
    return "\n".join(lines), works


class DiagnoseTest(unittest.TestCase):
    def test_a_bound_host_that_works(self):
        text, works = said(found())
        self.assertTrue(works)
        self.assertIn("--    this pod holds STRIPE_KEY, SENTRY_TOKEN", text)
        self.assertIn(f"ok    {HOST} is bound to a secret this pod holds: its requests go through Podded's "
                      "secret broker", text)
        self.assertIn("ok    the broker's certificate is trusted", text)
        self.assertIn(f"ok    the broker reaches {HOST} and verifies its certificate (GET / answered 404)", text)
        self.assertTrue(text.endswith(
            f"{HOST} works through the secret broker. If a request still gets 401 or 403 from {HOST}, the host "
            "refuses the key itself: ask an admin to check the secret's value on Keys & access."), text)

    def test_a_host_without_a_secret_is_not_bound(self):
        text, works = said(found(broker=False, trust=None, upstream=None))
        self.assertFalse(works)
        self.assertIn(f"ok    the egress proxy lets this pod reach {HOST}", text)
        self.assertIn(f"--    {HOST} is not bound to a secret this pod holds: its requests go through the egress "
                      "proxy unchanged, not through the secret broker", text)
        self.assertIn(f"{HOST} is not bound: a placeholder sent there arrives as it is, and the host refuses it. If "
                      f"it should be, ask an admin to bind to {HOST} a secret this pod's role holds, and to set its "
                      "value, on Keys & access.", text)
        self.assertNotIn("certificate", text)

    def test_the_trust_bundle_missing(self):
        text, works = said(found(trust={name: ("missing", BUNDLE) for name in check.TRUST_VARIABLES},
                                 bundle={"path": BUNDLE, "exists": False, "authorities": True}))
        self.assertFalse(works)
        self.assertIn(f"FAIL  the broker's certificate for {HOST} is not trusted: the pod's trust bundle "
                      "~/.pod/trust.pem is missing, and every trust variable points at it", text)
        self.assertIn("      Write it again (the pod's next start does too); if this still says so, ask an admin to "
                      "restart the pod:\n"
                      "        rm -f ~/.pod/trust.pem && cat /etc/ssl/certs/ca-certificates.crt "
                      "/etc/pod-trust/authorities.pem > ~/.pod/trust.pem", text)
        self.assertNotIn("ok    the broker's certificate", text)
        # The broker still reaches the host: only the pod's trust is wrong.
        self.assertIn(f"ok    the broker reaches {HOST}", text)
        self.assertTrue(text.endswith(f"{HOST} is bound and the broker reaches it, but tools in this pod do not trust "
                                      "the broker's certificate: fix it as said above."), text)

    def test_a_trust_bundle_that_does_not_trust_the_broker(self):
        text, works = said(found(trust={name: ("untrusted", BUNDLE) for name in check.TRUST_VARIABLES}))
        self.assertFalse(works)
        self.assertIn(f"FAIL  the broker's certificate for {HOST} is not trusted: the pod's trust bundle "
                      "~/.pod/trust.pem does not trust it, and every trust variable points at it", text)
        self.assertIn("rm -f ~/.pod/trust.pem && cat ", text)

    def test_a_trust_variable_unset_names_it_and_who_reads_it(self):
        trust = {name: ("ok", BUNDLE) for name in check.TRUST_VARIABLES}
        trust["NODE_EXTRA_CA_CERTS"] = ("unset", None)
        text, works = said(found(trust=trust))
        self.assertFalse(works)
        self.assertIn(f"FAIL  the broker's certificate for {HOST} is not trusted by Node.js: NODE_EXTRA_CA_CERTS is not "
                      "set\n      Run: export NODE_EXTRA_CA_CERTS=\"$HOME/.pod/trust.pem\"", text)
        self.assertIn("ok    the broker's certificate is trusted with SSL_CERT_FILE, CURL_CA_BUNDLE, REQUESTS_CA_BUNDLE, "
                      "PIP_CERT, GIT_SSL_CAINFO", text)

    def test_a_trust_variable_at_another_file(self):
        trust = {name: ("ok", BUNDLE) for name in check.TRUST_VARIABLES}
        trust["GIT_SSL_CAINFO"] = ("untrusted", "/home/dev/certs.pem")
        trust["REQUESTS_CA_BUNDLE"] = ("missing", "/nowhere.pem")
        text, _ = said(found(trust=trust))
        self.assertIn(f"FAIL  the broker's certificate for {HOST} is not trusted by git: GIT_SSL_CAINFO points at "
                      "~/certs.pem, which does not trust it\n"
                      "      Run: export GIT_SSL_CAINFO=\"$HOME/.pod/trust.pem\"", text)
        self.assertIn(f"FAIL  the broker's certificate for {HOST} is not trusted by Python's requests: "
                      "REQUESTS_CA_BUNDLE points at /nowhere.pem, which does not exist", text)

    def test_without_the_authorities_mounted_the_pod_needs_its_next_start(self):
        text, _ = said(found(trust={name: ("missing", BUNDLE) for name in check.TRUST_VARIABLES},
                             bundle={"path": BUNDLE, "exists": False, "authorities": False}))
        self.assertIn("      This pod has no Podded authorities (/etc/pod-trust/authorities.pem), which it gets when "
                      "it starts: ask an admin to restart it.", text)
        self.assertNotIn("cat ", text)


class ProxyTest(unittest.TestCase):
    """When the egress proxy does not open the tunnel, nothing else is checked."""

    def assertSays(self, proxy, *wanted, secrets=("STRIPE_KEY",)):
        text, works = said({"host": HOST, "secrets": list(secrets), "proxy": proxy,
                            "bundle": {"path": BUNDLE, "exists": True, "authorities": True}})
        self.assertFalse(works)
        for line in wanted:
            self.assertIn(line, text)
        self.assertNotIn("broker's certificate", text)
        return text

    def test_a_session_without_the_proxy(self):
        self.assertSays({"error": "unset"}, "FAIL  this session has no HTTPS_PROXY, so no tool reaches "
                        f"{HOST}: open a new SSH session, which gets it from the pod")

    def test_the_proxy_does_not_answer(self):
        self.assertSays({"error": "the egress proxy (egress-proxy:3128) does not answer: Connection refused"},
                        "FAIL  the egress proxy (egress-proxy:3128) does not answer: Connection refused\n"
                        "      Ask an admin to check the egress proxy on the machine.")

    def test_the_proxy_refuses_the_pods_credentials(self):
        self.assertSays({"status": 407, "squid_error": "ERR_CACHE_ACCESS_DENIED", "broker_text": None},
                        "FAIL  the egress proxy refuses this session's credentials (407): open a new SSH session; "
                        "if it goes on, ask an admin to check the pod")

    def test_a_host_the_role_does_not_allow(self):
        self.assertSays({"status": 403, "squid_error": "ERR_ACCESS_DENIED", "broker_text": None},
                        f"FAIL  the egress proxy refuses {HOST}: it is not on the allowed hosts of this pod's role, so "
                        "no secret this pod holds is bound to it either. Ask an admin to allow it.")

    def test_the_broker_down(self):
        self.assertSays({"status": 503, "squid_error": "ERR_CANNOT_FORWARD", "broker_text": None},
                        f"FAIL  the egress proxy could not open a connection to {HOST} (503, ERR_CANNOT_FORWARD)",
                        f"      If {HOST} is bound to a secret this pod holds, the secret broker does not answer: ask "
                        "an admin to check it on the machine. Otherwise, check that the host exists and answers "
                        "HTTPS.")

    def test_without_a_secret_the_broker_is_never_the_cause(self):
        text = self.assertSays({"status": 503, "squid_error": "ERR_DNS_FAIL", "broker_text": None},
                               f"FAIL  the egress proxy could not open a connection to {HOST} (503, ERR_DNS_FAIL)",
                               "      Check that the host exists and answers HTTPS.", secrets=())
        self.assertNotIn("secret broker", text)

    def test_the_broker_refuses_the_tunnel(self):
        why = f"Blocked by Podded's secret broker: it has no certificate authority for {HOST} yet."
        self.assertSays({"status": 403, "squid_error": None, "broker_text": why}, f"FAIL  {why}")


class HostTest(unittest.TestCase):
    """What the broker says of the host itself, past the pod's trust."""

    def test_a_host_whose_certificate_does_not_verify(self):
        why = (f"Podded's secret broker did not send this request: the certificate of {HOST} does not verify "
               "against public authorities (x509: certificate signed by unknown authority). Nothing was sent.")
        text, works = said(found(upstream={"status": 502, "broker_text": why}))
        self.assertFalse(works)
        self.assertIn(f"FAIL  {why}\n      The broker's side, not the pod's or the key's: ask an admin to look at "
                      f"{HOST} from the machine.", text)
        self.assertNotIn(f"{HOST} works", text)

    def test_the_broker_cannot_be_asked(self):
        text, works = said(found(upstream={"error": "timed out"}))
        self.assertFalse(works)
        self.assertIn(f"FAIL  no answer to GET / on {HOST} through the broker: timed out", text)

    def test_a_tls_error_through_the_proxy(self):
        text, works = said({"host": HOST, "secrets": [], "proxy": {"status": 200}, "tls_error": "EOF occurred",
                            "bundle": {"path": BUNDLE, "exists": True, "authorities": True}})
        self.assertFalse(works)
        self.assertIn(f"FAIL  no TLS connection to {HOST} through the egress proxy: EOF occurred", text)


if __name__ == "__main__":
    unittest.main()
