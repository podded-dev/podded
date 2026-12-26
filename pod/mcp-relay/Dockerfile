# The MCP relay (ADR 19): the one MCP server of every pod, which calls the team's services' MCP servers
# with the machine's tokens. Runs in its own namespace (private-ai-mcp), never in a pod's. Go's standard
# library only (go.mod has no requirement), built on the build machine for the target, without emulation.
FROM --platform=$BUILDPLATFORM golang:1.27.4-trixie@sha256:0265811751813d84b20ece57dc7af6c2f9832595c5e8dc3d138f05aca9f9bf28 AS build
ARG TARGETARCH
WORKDIR /src
COPY go.mod *.go ./
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -trimpath -ldflags=-s -o /mcp-relay .

# The base the other images use. ca-certificates: the public authorities the services are verified
# against, pinned with the image.
FROM debian:trixie-slim@sha256:a72b4433de1cf7d6bae0c4cee74d0547f58601a643b3375f070c51600d63b6b2

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /mcp-relay /usr/local/bin/mcp-relay

USER 10003:10003
EXPOSE 8000
ENTRYPOINT ["/usr/local/bin/mcp-relay"]
