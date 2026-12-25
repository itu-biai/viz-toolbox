# Sharing and reproducibility

The workspace exports a JSON file with the source revision, time, image names
and SHA-256 hashes, native-pixel selections, panel parameters, computed
results and layout. Image bytes are never embedded in a workspace or link.

To restore a workspace, open the site on a fresh page, choose **Import
workspace**, then choose **Reopen images** and select the original local
files. The workspace checks all hashes before loading and compares the
recomputed results with the saved values. **Copy link** carries the same
settings and image identities in a URL, without computed results. Example
images are loaded automatically. The recipient must reopen any local images.

**Export methods** writes a paragraph with the analyses, parameters, source
revision and a repository citation. CSV and PNG exports carry the build
revision. The `make build` and `make dev` commands stamp the current Git commit
into the site. A direct Hugo invocation without `HUGO_BUILD_REVISION` labels
outputs `unversioned`.

Session JSON files from the former single-tool pages import into the
workspace as one analysis each. The conversion keeps the exact pixels each
tool measured. See the [workspace guide](workspace.md).
