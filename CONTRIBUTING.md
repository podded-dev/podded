# Contributing

Bug reports are welcome as [GitHub issues](https://github.com/podded-dev/podded/issues), questions and
ideas in [Discussions](https://github.com/podded-dev/podded/discussions). For a vulnerability, see
[`SECURITY.md`](SECURITY.md) instead.

**Pull requests from outside are not accepted yet.** The contributor agreement is still to be chosen;
until then, please open an issue describing the change.

## Before you change something

- [`CONTEXT.md`](CONTEXT.md) is the vocabulary: use its words in code, issues and docs.
- [`docs/adr/`](docs/adr/) holds the decisions. A change that goes against one needs a new one.

## Running the tests

These are what CI runs. From the root of the repository, with Python 3:

```sh
python3 -m unittest discover -s agent      # the real age-keygen is also tested when `age` is installed
python3 -m unittest discover -s release
python3 -m pip install PyYAML==6.0.3
python3 -m unittest discover -s pod
python3 pod/images.py check                # the tool catalog is in step with the images
```

The two relays written in Go, in `pod/secret-broker` and `pod/mcp-relay`: `go vet ./... && go test -race ./...`.

The dashboard, the website and the documentation each run on their own, from their folder:

```sh
npm ci
npm run lint && npm run typecheck && npm test && npm run build
```

The pod images, with Docker ([`pod/README.md`](pod/README.md)):

```sh
pod/build-local.sh && python3 pod/tests/smoke.py
```
