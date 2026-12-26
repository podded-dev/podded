#!/bin/sh
# Entry point of every tool image, run as a pod's init container: copies /tools/$TOOL into the shared
# volume mounted at /opt/tools and links its commands into /opt/tools/bin (on the pod's PATH).
# Needs no network. Safe to run again (an emptyDir outlives a restarted init container).
set -eu

src="/tools/$TOOL"
dest="/opt/tools/$TOOL"
bin=/opt/tools/bin

rm -rf "$dest.new"
# Not -a: the files belong to root in the image and the init container is not root.
cp -RP "$src" "$dest.new"
rm -rf "$dest"
mv "$dest.new" "$dest"

mkdir -p "$bin"
# Links left by an older version of this tool that no longer has the command.
for link in "$bin"/*; do
  if [ -L "$link" ] && [ ! -e "$link" ]; then
    case "$(readlink "$link")" in "$dest"/*) rm -f "$link" ;; esac
  fi
done
for cmd in "$dest"/bin/*; do
  [ -e "$cmd" ] || continue  # no bin/ folder
  name="${cmd##*/}"
  link="$bin/$name"
  # Two tools giving the same command would make the pod depend on init container order.
  if [ -L "$link" ] && [ "$(readlink "$link")" != "$cmd" ]; then
    echo "install-tool: $name is already provided by $(readlink "$link")" >&2
    exit 1
  fi
  ln -sfn "$cmd" "$link"
done
echo "install-tool: $TOOL installed"
