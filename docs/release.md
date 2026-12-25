# Citable release checklist

`CITATION.cff` currently identifies BioAI Lab as the group author. Before a
release, confirm the author order and add verified ORCIDs. Update `version`
and add `date-released` only when that version exists. Add a Zenodo DOI only
after Zenodo has archived the matching release.

The project is released under the MIT license. `LICENSE`, the README,
`CITATION.cff` and `pyproject.toml` must keep stating the same license.

To archive a release, connect the repository in the lab's
[Zenodo GitHub integration](https://support.zenodo.org/help/en-gb/24-github-integration),
create a GitHub release for the approved version, then confirm that Zenodo
archived that exact tag and minted its DOI. Record the DOI in `CITATION.cff`
and the README, and verify GitHub displays **Cite this repository** and the
chosen license. GitHub displays the citation action when a valid
`CITATION.cff` is present on the default branch.
