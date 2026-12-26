# The secret broker (ADR 17): swaps application secrets' placeholders for their values in requests to
# bound hosts. Runs in its own namespace (private-ai-broker), never in a pod's. Go's standard library
# only (go.mod has no requirement), built on the build machine for the target, without emulation.
FROM --platform=$BUILDPLATFORM golang:1.27.4-trixie@sha256:0265811751813d84b20ece57dc7af6c2f9832595c5e8dc3d138f05aca9f9bf28 AS build
ARG TARGETARCH
WORKDIR /src
COPY go.mod *.go ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -trimpath -ldflags=-s -o /secret-broker .

# The base the other images use. ca-certificates: the public authorities that real hosts are verified
# against, pinned with the image.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /secret-broker /usr/local/bin/secret-broker

USER 10002:10002
EXPOSE 3129
ENTRYPOINT ["/usr/local/bin/secret-broker"]
