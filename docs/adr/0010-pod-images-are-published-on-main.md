# 10. The pod images are published on main, not by the release tag

Status: accepted (ticket #157)

## Context

Tagging a version packages `installer/`, `agent/` and the tool catalog and publishes the result to
the releases repo. The pod and tool images are built and pushed by a different workflow, **Pod
images**, which runs on `push: main` whenever `pod/**` or the catalog changes.

Publishing images from a branch rather than from the release looks like a hole: a release is
supposed to name the exact bytes it installs, and nothing in the tag itself builds an image. #157
asked whether publishing should move to the tag to close it.

It is not a hole. Each image tag carries the hash of the files it was built from, so a tag is never
pushed twice and a published digest never changes. After pushing, the same job runs
`python3 pod/images.py pin`, which writes the registry digests into
`dashboard/lib/tool-catalog.data.json` and commits them to main. The catalog ships inside the
release package, `install.sh` copies it next to the agent, and `agent/pods.py` refuses any image
without a digest. By the time a version is tagged the digests are already fixed, reviewed and in
git.

## Decision

Image publishing stays on `push: main`. The release tag packages the catalog as it stands and
publishes no images.

## Consequences

- A tag is reproducible down to the bytes: it carries the digests it ships, and they were pinned in
  an earlier, reviewable commit.
- Moving the build to the tag would invert that. The tag would have to publish the images and then
  pin their digests in a commit made *after* it, so the tag would no longer contain the digests of
  the images it installs.
- The cost is that images reach the registry before any release asks for them. Nothing installs them
  until a release ships a catalog that names them, so unused tags are the only waste.
- Nothing stops a tag being cut while the catalog still holds a `null` digest. Today the publish job
  pins in the same run, so the window is small, and a pod with an unpinned image fails to render
  with "The image … is not published yet." Making the release build refuse an unpinned catalog is
  the obvious guard; it is not built.
