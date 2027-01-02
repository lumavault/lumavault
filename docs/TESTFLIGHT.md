# Cinema on TestFlight

How to put a new build of the Cinema iPhone and iPad app on TestFlight, and how to give someone
access to it. Apple TV is not covered: the upload script builds the iOS app only.

## Once per Apple account

Needs a paid Apple Developer Program membership.

1. In [App Store Connect](https://appstoreconnect.apple.com), open Business and accept any
   agreement that is waiting. Only the Account Holder can, and Apple blocks new apps until then.
2. In the [developer portal](https://developer.apple.com/account/resources/identifiers/list), add
   an identifier: App IDs, then App, with the explicit bundle ID `xyz.lumavault.cinema`. Leave every
   capability as it is.
3. In App Store Connect, open Apps, click +, then New App. Choose iOS, the bundle ID from step 2,
   and any SKU, for example `lumavault-cinema`.
4. In the app's TestFlight tab, click + beside Internal Testing. Name the group, turn on automatic
   distribution, and add yourself. Internal testers must be users on the App Store Connect account.

## Once per Mac

1. Install Xcode and sign in to the same Apple account under Settings, Accounts.
2. Install `buf`, which generates the API code: `brew install buf`.
3. Create `apps/cinema/apple/Signing.local.xcconfig` with the line below. Git ignores this file.
   The repo is public, so never commit the team ID.

   ```
   DEVELOPMENT_TEAM = <your Apple team ID>
   ```

## Upload a build

From a clean checkout of `main`:

```bash
apps/cinema/apple/scripts/testflight.sh
```

The script generates the API code, archives the app, signs it, and uploads it. The build number is
the current UTC time, so it never repeats.

The version number is `MARKETING_VERSION` in the Xcode project. Its first two numbers match the
server's release and the last one is the app's own, so app 0.2.3 and server 0.2.1 can both be
current.

- App fix: raise the last number, then upload.
- Milestone release, such as server 0.3.0: set the app to the same 0.x, here 0.3.0, and upload, even
  if the app itself did not change. Apps that fall two milestones behind are asked to update.

Apple processes the build before it appears in the TestFlight tab, and emails you if it finds a
problem. Internal testers with automatic distribution then get it without another step. Each build
stops working 90 days after upload, so upload a new one before then.

## Add a tester

Each person needs two invitations, both sent to one email address at a time. Do not turn on the
public TestFlight link.

1. Portal: invite them, so they have an account on the server.
2. TestFlight: in the app's TestFlight tab, open the group under External Testing, click + beside
   Testers, and enter their email. The first time, create the group with + beside External Testing.

They install Apple's TestFlight app, open the invitation email on their device, and install Cinema
from it. In Cinema they enter the server address and sign in with their Portal account.

The first build given to an external group goes through Apple's beta review, and nobody in the group
can install it until Apple approves. Later builds of the same version may not need a full review.
Before the first submission, fill in Test Information: the app description, a feedback email, a
contact, and a sign-in for the reviewer. Type the reviewer's password only into App Store Connect.

Apple's own pages: [internal testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/),
[external testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/).
