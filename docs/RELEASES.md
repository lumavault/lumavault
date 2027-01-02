# Making a release

A release is a named version of LumaVault, such as v0.1.0, that the NAS installs with
`./upgrade.sh`. It is a commit on `main` that CI already tested, under a name people can say. The
images are not built again, so testers get exactly what was tested.

Use the next middle number for a milestone (v0.1.0, then v0.2.0) and the next last number for
fixes in between (v0.1.1).

The Apple app shares the first two numbers but counts its own fixes, so app 0.2.3 and server
v0.2.1 belong together. A fix release of the server needs no new app. A milestone release does.
Before you make one, such as v0.2.0:

- Merge a pull request that sets `MARKETING_VERSION` in the Cinema Xcode project to the new
  milestone, such as 0.2.0, and `OLDEST_APP_VERSION` in `apps/api/src/constants.ts` to the one
  before it, such as 0.1.0. An API test fails when they do not fit together. For v0.1.0 both
  already say 0.1.0.
- Upload that app to TestFlight.

Then make the release:

1. On GitHub, open Actions, then Release, then Run workflow. Leave the branch on `main`.
2. Type the version, such as `v0.1.0`.
3. Leave the commit empty to release the newest commit on `main`, or paste a full commit hash.
4. Write a few words for testers if you like. They appear above the list of merged pull requests.
   The first release has no list, because there is no earlier release to compare with.
5. Press Run workflow. It takes about a minute.
6. Sign in to the NAS and run `./upgrade.sh`. See [Upgrade](NAS.md#upgrade).

The run stops before it publishes anything when the version is taken or not newer than the last
one, the commit is not on `main` or is older than the last release, CI has not passed for it, or
one of its images is missing. The run's log says which. If CI is still running, wait and try
again.

If a run fails after that, run it again with the same version and commit. The images get their
version name first and the release comes last, so nothing is offered to the NAS too early.

To check that a release's images are there:

```bash
docker manifest inspect ghcr.io/lumavault/api:v0.1.0
```

A release cannot be taken back once the NAS runs it, because the NAS never goes to an older
version. Fix the problem on `main` and release the next version.
