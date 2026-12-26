"""The Python clients of the secret broker's compatibility matrix (pod/tests/smoke.py), each used as a
developer would, with the placeholder from SMOKE_API_KEY in its usual place.

Usage: python3 clients.py requests|httpx|stripe|stripe-default|openai <host>

Prints what the host answered; for openai, each streamed piece with the milliseconds since the request
("first@120 second@3130"), so a buffered stream shows.
"""
import os
import sys
import time

client, host = sys.argv[1:]
key = os.environ["SMOKE_API_KEY"]
headers = {"Authorization": f"Bearer {key}"}


def run_requests():
    import requests
    return requests.get(f"https://{host}/", headers=headers, timeout=10).text


def run_httpx():
    import httpx
    return httpx.get(f"https://{host}/", headers=headers, timeout=10).text


def run_stripe():
    import stripe
    # Stripe verifies hosts against its own certificate list, not the pod's: the docs give this line.
    stripe.ca_bundle_path = os.environ.get("SSL_CERT_FILE", stripe.ca_bundle_path)
    return run_stripe_default()


def run_stripe_default():
    """Without that line, which the docs list as an exception."""
    import stripe
    client = stripe.StripeClient(key, base_addresses={"api": f"https://{host}"}, max_network_retries=0)
    return client.v1.balance.retrieve().object


def run_openai():
    import openai
    client = openai.OpenAI(api_key=key, base_url=f"https://{host}/v1")
    start = time.monotonic()
    stream = client.chat.completions.create(model="smoke", messages=[{"role": "user", "content": "hello"}],
                                            stream=True)
    pieces = []
    for chunk in stream:
        if chunk.choices and chunk.choices[0].delta.content:
            pieces.append(f"{chunk.choices[0].delta.content}@{int((time.monotonic() - start) * 1000)}")
    return " ".join(pieces)


try:
    print(globals()[f"run_{client.replace('-', '_')}"]())
except Exception as error:  # what the developer would see, on one line
    print(f"{client}: {type(error).__name__}: {error}", file=sys.stderr)
    sys.exit(1)
