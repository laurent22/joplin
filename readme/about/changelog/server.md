# Joplin Server Changelog

## [server-v3.8.2](https://github.com/laurent22/joplin/releases/tag/server-v3.8.2) - 2027-01-01T11:59:07Z

- New: Add support for logging in to the website with a passkey (#17466)
- Improved: Add APP_BIND_ADDRESS to set the listening address (#17472)
- Improved: Disable passkeys by default, and document them for Joplin Cloud only (c631261)
- Improved: Name passkeys after the password manager that created them, and allow renaming them (11e19d1)
- Fixed: Fix crash when a client aborts a file upload (#17433)
- Fixed: Fix shared items not being processed after a user joins a large share (#17479)
- Security: Prevent a user's name from changing the recipient of an email (dd271fe)

## [server-v3.8.1](https://github.com/laurent22/joplin/releases/tag/server-v3.8.1) - 2026-12-22T17:15:09Z

- Improved: Add option to disable email/password login on the API (#17069) (#16969 by [@Rygaa](https://github.com/Rygaa))
- Improved: App details are lost when the owner is not logged in before authorising the app (#17158 by [@Rygaa](https://github.com/Rygaa))
- Improved: Change expected share-related warning to info level (727ff5d)
- Improved: Delete disabled accounts oldest first and at a faster rate (37b7d70)
- Improved: Delete every copy of an item when an account has several items for the same Joplin ID (#17129)
- Improved: Do not log an error when an item created by a concurrent request is saved as an update (17773ae)
- Improved: Do not process all changes again when the last processed change has been deleted (#17410)
- Improved: Do not warn about shared items refused because of a name conflict (#17196)
- Improved: Email the user when a new app or browser signs in to their account (#17159 by [@Rygaa](https://github.com/Rygaa))
- Improved: Encourage users to enable MFA (#16971) (#16968 by [@Rygaa](https://github.com/Rygaa))
- Improved: Improve performance of loading info.json and other files that cannot be shared (#17412)
- Improved: Log missing share on item update as info instead of warning (92f68b1)
- Improved: Long email overflows the admin users page (#17282) (#17232 by [@Rygaa](https://github.com/Rygaa))
- Improved: Merge duplicate items inside a share (#17132)
- Improved: Only let the recipient accept or reject a share invitation (a6bffeb)
- Improved: Only render notes through the note_id parameter of a published note (43e2042)
- Improved: Use the same item consistently when an account has several items for the same Joplin ID (#17128)
- Fixed: Fix 500 error when loading an encrypted published note (#17366 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix error when an item is uploaded twice at the same time (4563991)
- Fixed: Fix leaving a share can delete items in the share for all members (#17360 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix password reset token being accepted more than once by concurrent requests (#17192)

## [server-v3.7.6](https://github.com/laurent22/joplin/releases/tag/server-v3.7.6) - 2026-11-16T11:06:16Z

- Improved: Remove incorrect warning from log (7aeed5a)
- Security: Do not return the message of unexpected errors, such as database errors, to clients, and escape request text in logged error messages (c934c17)
- Security: Only accept a delta limit from 1 to 1000 (4360b81)
- Security: Only return non-sensitive fields when listing users (e454395)
- Security: Send at most one alert per hour when the recovery codes are viewed (926f9bf)

## [server-v3.7.5](https://github.com/laurent22/joplin/releases/tag/server-v3.7.5) - 2026-11-11T19:32:46Z

- Improved: Reduce database load of the orphaned items task (#17061)
- Security: Check the token on the account confirmation page when confirm_email=0 (dfe4a24)
- Security: Do not reveal the owner's user ID on public share API (fbf73e5)

## [server-v3.7.4](https://github.com/laurent22/joplin/releases/tag/server-v3.7.4) - 2026-11-05T08:18:56Z

- New: Add a check that does not count to the per-account limiter (738590a)
- New: Add tests for the share recipient end point (61474c9)
- Improved: Count batch upload size in characters, as the client does (299b48d)
- Improved: Doc: Explain that the reverse proxy must set the X-Real-IP header (76ed94a)
- Improved: Give account confirmation tokens their own purpose (d4a0e40)
- Improved: Keep team invitation links valid after a refusal, include the team owner's shares when removing a member, and clarify the user content warning (92227cc)
- Improved: Load an item's content once when several users have it (07d4014)
- Improved: Log rejected cross-site sign-in requests (d3136c4)
- Improved: Make the token purpose a required argument (82e5195)
- Improved: Only email the owner about a publication when the published item is encrypted (3f4f9b6)
- Improved: Test that only the share owner can move the root folder of a shared notebook (bb7fd30)
- Improved: Validate pagination parameters (0c9e457)
- Fixed: Fix email-to-note timing out on slow tracking pixels (cfa2e0b)
- Security: Add a per-account brute force limiter for logins (155c32f)
- Security: Bind team invitation tokens to their invitation (015822f)
- Security: Build a published notebook's tree from metadata, loading contents one at a time only when something changed, guard against folder loops, and shorten long titles (25d3ccc)
- Security: Build each published notebook once at a time, reuse unchanged titles, and limit concurrent rebuilds (dfb5195)
- Security: Cancel pending email changes and outstanding tokens when the password changes (46d85c4)
- Security: Check login attempts on one account one at a time, unblock an account on password reset, and key the licence limiter on the client IP (ef70d3a)
- Security: Check the sharer's permissions before looking up an invitation's recipient, and limit invitations to 50 per hour (7077c1e)
- Security: Count every wrong MFA code, as a repeated code is a new guess once the code has changed (46d1611)
- Security: Do not let share invitations from a disabled account be accepted or listed (2810d8b)
- Security: Do not reveal whether an email has an account (8a74768)
- Security: Do not share an item into an account that already has a different item with the same name (4fee80c)
- Security: Email the account owner when a note or notebook is published (5751737)
- Security: Fix regressions in the account changes: only require a confirmed email when emails can be sent, keep LDAP admins and accounts working when LDAP is turned off, and count email changes once the password is checked (88cd094)
- Security: Generate model ids and inbox email addresses with a secure random generator (9e85486)
- Security: Keep an account with MFA blocked after a password reset (8e2a88b)
- Security: Let the owner of a blocked account log in with their password and a valid MFA code, with wrong codes counted separately (34062ca)
- Security: Limit password length before checking its strength (f327f9a)
- Security: Limit the size of buffered request bodies and remove uploaded temp files after each request (11d5343)
- Security: Manage LDAP accounts from the directory only, never log in to an admin account with LDAP, and disable signup with SAML or LDAP (fcca799)
- Security: Only accept a SAML response issued for this server and only once, and limit failed login codes across the server (3399a16)
- Security: Only accept a numeric status when responding to a share invitation, so that a string cannot get past its checks (78512d7)
- Security: Only accept a single valid address as a new email, limit email changes to 3 per hour, and never send an email to a list of addresses (f571912)
- Security: Only accept the X-API-AUTH header on API routes, and warn when user content is served from the same site (b806dfe)
- Security: Only allow associating resource blobs with a share via share_id (4cb3f66)
- Security: Only allow the share owner to change the share of its root folder (3609476)
- Security: Only complete an email change with the token sent to the new address (4c5d2c9)
- Security: Only count distinct rejected credentials in the per-account login limiter (d14fcdd)
- Security: Only download email-to-note images from public network addresses (4a173f4)
- Security: Only give a user's public key to logged in users, and count the lookup as an invitation (882a680)
- Security: Only issue a checkout confirmation token for the account that checkout created (4c00496)
- Security: Only let read-only share participants leave a shared notebook, and only the owner move it (464926f)
- Security: Only list the items of a published notebook's own share (184c2bd)
- Security: Only resolve the links of a published note to the publisher's own items (2bac6d3)
- Security: Prevent account takeover via the Stripe checkout flow (b6d6b48)
- Security: Recognise a replayed SAML response from its signed assertion rather than its response ID (c1bb35e)
- Security: Refuse a login without a password before trying LDAP, so that the directory never receives an unauthenticated bind (f9f725d)
- Security: Refuse a share invitation when any of its items has the same name as one of the recipient's items (02dd16b)
- Security: Refuse cross-site sign-in form submissions, and show the signed-in account on the app consent page (58d11e8)
- Security: Refuse the admin panel to disabled admins, and revoke sessions and apps when an account is disabled (973dd09)
- Security: Refuse the item pages of the website to disabled accounts (ebaeb20)
- Security: Reject Joplin items whose id does not match their name, or whose type changes (efa68ac)
- Security: Remove every uploaded temp file, and only cap bodies by their media type (ea1ec06)
- Security: Render published notes without typographer, as in the apps, and cache the rendered notes (c6bb7b6)
- Security: Require a confirmed email address to invite someone to a shared notebook or to accept an invitation (ca76cf1)
- Security: Require email confirmation when changing it via the API (542df70)
- Security: Require the current password to change the email, and fix regressions in the account token changes (cb16222)
- Security: Require the current password to change the password, MFA or recovery codes (30e88b7)
- Security: Send at most one publish notification email per minute (71bbeed)
- Security: Serve a cached published notebook while it is refreshed, refresh one per owner at a time, and render notes for each share separately (b507b2e)
- Security: Show the MFA code field when the website login of a blocked account is refused (4b5218f)
- Security: Stop email to note HTML from stalling the server: make html-minifier's line splitting linear, shorten long whitespace runs, and import at most 1M characters of HTML (ac87b0d)
- Security: Stop serving a published note once the publisher no longer has access to it (e0d73f5)
- Security: Take as long to refuse a login for an unknown email as for a wrong password, and only ask for the MFA code after the password is checked (8a9fd5e)
- Security: Validate batch upload items before allocating them (59b5a0f)
- Security: Validate lock client IDs and limit the number of locks per user (99129c8)
- Security: Validate the MFA secret and codes, and always restore the shared TOTP options (8c9c7be)

## [server-v3.7.3](https://github.com/laurent22/joplin/releases/tag/server-v3.7.3) - 2026-10-23T10:33:53Z

- New: Add rate limiting to the signup and password reset endpoints (#16467)
- Improved: Accessibility: Associate labels with controls on the "Your Profile" page (#16588 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Allow syncing with a web app instance hosted on a custom domain (#16760 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Do not log failed image downloads as warnings (#16493)
- Improved: Do not log invalid requests as errors (#16492)
- Improved: Handle locked notes inside shared notebooks (#16579) (#16336 by [@keshav0479](https://github.com/keshav0479))
- Improved: Only record changes for resource blobs under the .resource/ directory (4724e3c)
- Improved: Pin Node version to 24.22.1 (23c85cd)
- Improved: Published notebook notes cannot be scrolled down on Android browsers (#16702) (#16669 by [@Rygaa](https://github.com/Rygaa))
- Improved: Published notebook sidebar has no overlay on small screens (#16798) (#16795 by [@Rygaa](https://github.com/Rygaa))
- Improved: Restore footer (#16763) (#16757 by [@Rygaa](https://github.com/Rygaa))
- Improved: Updated packages adm-zip (v0.5.18), fs-extra (v11.3.6), tar (v7.5.19)
- Fixed: Applications tab: Fix web app is marked as "unknown" (#16478 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix Stripe subscription item being located by position instead of price (ef70b72)
- Fixed: Fix account not being created when the Stripe customer has no name (#16557)
- Fixed: Fix notification read-state being updatable by non-owner (#16466)
- Fixed: Fixes sync errors when an upload is retried (#16491)

## [server-v3.7.2](https://github.com/laurent22/joplin/releases/tag/server-v3.7.2) - 2026-09-07T16:29:45Z

- New: Add OrphanTrace logging to investigate orphaned items bug (#15709)
- Improved: Allow configuring the default admin password with an environment variable (#15655 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Allow searching emails by full name or email (8d90057)
- Improved: Display JSB banner on larger Joplin Server instances (#16255)
- Improved: Don't include dev dependencies in the built image (#15472) (#15432 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Enforce session and CSRF checks on the application authorisation POST (#16270)
- Improved: Give focus to MFA field when it is displayed (380401c)
- Improved: Harden user-content responses against XSS via uploaded resources (#15787)
- Improved: Hardening: Disable the `__proto__` property (#15765 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Improve UUID generation logic (#15656 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Improve `items/` route validation logic (#15657 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Improve logging for shared notebook maintenance (#16400)
- Improved: Make LDAP login logic safer (#15707 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Prevent SAML login from accessing existing local password accounts (#15647)
- Improved: Prevent pending share recipients from writing items into shared folders before accepting the invitation (dff533c)
- Improved: Publishing an old note may display an error "Missing property deleted_time" (#16175) (#16132 by [@Rygaa](https://github.com/Rygaa))
- Improved: Record which app screen a Joplin Cloud sign-up started from (b5ed2c9)
- Improved: Reject items with a null byte in any field (#15489)
- Improved: Scope password-reset tokens to their intended purpose (#16274)
- Improved: Silence Katex warnings (#15839)
- Improved: Speed up batch deletes by using whereIn instead of OR chains (#15705)
- Improved: Upgrade samlify to v2.13.1 (#15658 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Validate transcribe job ID to prevent path traversal in proxy endpoint (d97a509)
- Fixed: Allow SVG resources to be served inline (#15814) (#15802)
- Fixed: Auto-unlock database after failed server migration (#15509) (#15507)
- Fixed: Fix "password has not been changed" warning not shown in some cases where it should be (#15747 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix Fountain rendering issue (#15659 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix LDAP user auto-creation (#15847) (#15725 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix SQLite database getting permanently locked (#16244) (#15226 by [@ivan](https://github.com/ivan))
- Fixed: Fix orphaned items task timing out on large databases (#15704)
- Fixed: Fixed LDAP connection leak when login exits early (#15855) (#15857 by [@tillo](https://github.com/tillo))
- Fixed: Fixed published notes reusing disabled owner shares (#15454) (#15373 by [@Rygaa](https://github.com/Rygaa))

## [server-v3.7.1](https://github.com/laurent22/joplin/releases/tag/server-v3.7.1) - 2026-05-18T10:41:28Z

- New: Add rate limiter on SAML auth code endpoint (#15433)
- Improved: Joplin Server/Cloud sync: Improve item deletion performance (#15392 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Performance: Store update changes per-user, rather than per-item (#14712 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix XSS vulnerability in HTML notes (#15435)
- Fixed: Fix banner handling (51637d6)
- Fixed: Fix conditions for sending oversized account emails (#15271 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix database connection pool corruption after transaction failures (e7631bc)
- Fixed: Fix database connection pool corruption when processing orphaned items (2f4f0a5)
- Fixed: Fix startup can fail after downgrading if an interrupted task no longer exists (#15301 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Static asset resolution fails on Windows due to backslash path separators (#15396) (#15395 by [@Rygaa](https://github.com/Rygaa))

## [server-v3.6.1](https://github.com/laurent22/joplin/releases/tag/server-v3.6.1) - 2026-04-20T16:54:33Z

- New: Add support for MFA (#14081)
- Improved: Downgrade password reset log for non-existent users to info (#15139)
- Improved: Downgrade unsupported image format log to info level (02d9222)
- Improved: Improve name generation for uploaded files (#14392 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Move deletion of objects outside of transaction block (#14898)
- Improved: Optimize orphaned items query using NOT EXISTS (#15138)
- Improved: Performance: Improve performance of share maintenance task (#14484 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Remove support for DELTA_INCLUDES_ITEMS (#14393 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Updated packages @rollup/plugin-commonjs (v28.0.9), @rollup/plugin-node-resolve (v16.0.3), @rollup/plugin-replace (v6.0.3), dayjs (v1.11.19), form-data (v4.0.5), fs-extra (v11.3.3), glob (v11.1.0), katex (v0.16.23), ldapts (v8.0.36), qrcode (v1.5.4), rate-limiter-flexible (v7.4.0), raw-body (v3.0.2), react (v19.1.5), samlify (v2.10.2), sass (v1.95.1), sharp (v0.34.5), short-uuid (v5), style-to-js (v1.1.21), turndown (v7.2.2)
- Fixed: Admin emails sorting fails due to invalid user_id column (#14399) (#14355 by [@devanmolx](https://github.com/devanmolx))
- Fixed: Allow changing the password for the admin account when SAML is enabled (#14135) (#14131 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix certain note content is corrupted when uploaded to the server (#14379) (#14343 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix delta API can return changes in wrong order (#14713 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix new clients on an existing account can download previously unshared items (#14289) (#14110 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix savepoint not being rolled back on unique constraint errors during sync (#15140)
- Fixed: Fix share processing task failure (#14795 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix tasks getting permanently stuck after database errors (#15137)
- Fixed: Fix user can incorrectly retain access to shared items in some cases (#14438 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix user can incorrectly retain access to shared items in some cases (#14445 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix warning when unsharing folder (#14134) (#14107 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fixed heartbeat task hanging (#15136)
- Fixed: Redirect to correct share when following links between independently published notes (#14963) (#583 by [@Rygaa](https://github.com/Rygaa))
- Fixed: Remove warning logged on first startup (#14401) (#14384 by [@yugalkaushik](https://github.com/yugalkaushik))
- Fixed: Update item ownership information when the original owner no longer has access (#14469) (#14107 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))

## [server-v3.5.2](https://github.com/laurent22/joplin/releases/tag/server-v3.5.2) - 2025-12-19T21:28:39Z

- Improved: Ensure that shared items are processed in the correct order (#13858 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Periodically delete old backups for archived accounts (#13741 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Updated packages fs-extra (v11.3.2), mermaid (v11.10.1), sharp (v0.34.4)
- Fixed: Confusing error message if a published note has not been synced to the server (#13059)

## [server-v3.5.1](https://github.com/laurent22/joplin/releases/tag/server-v3.5.1) - 2025-12-03T11:56:31Z

- New: Add support for DELETE_EXPIRED_SESSIONS_SCHEDULE to prevent auto-logout when using SAML login (ae289be)
- Improved: Add LOG_LEVEL env var to control logging verbosity (#13503) (#13147 by [@bartolomeo](https://github.com/bartolomeo))
- Improved: Database: Adjust connection pool configuration, make connection pool size configurable (#13681 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Enable publish and share notebook for SAML login (defe36b)
- Improved: Improve SAML login error handling and add doc regarding email and displayName attributes (98effef)
- Improved: Improve error message when font file cannot be loaded (#13682 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Improve error when attempting to load certain routes that do not exist (#13683 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Optimise delta query (#13650)
- Improved: Optimise delta sub-query (#13633)
- Improved: Performance: Improve performance of requests-per-minute logger (#13670 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Performance: Improve performance of updating shared items, generating reports (#13674 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Remove query optimisation that now seems to be slower with newer versions of Postgres (66fa3fc)
- Improved: SAML users cannot modify their own profile at all (#13378) (#13369)
- Improved: Save and query less data when creating and updating items (#13739 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Slightly improve delta performance (#13730 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Update `@aws-sdk/client-s3` to v3.928.0 (#13673 by [@saturneric](https://github.com/saturneric))
- Improved: Updated packages @adobe/css-tools (v4.4.4), dayjs (v1.11.18), follow-redirects (v1.15.11), form-data (v4.0.4), koa (v2.16.2), ldapts (v8.0.9), mermaid (v11.9.0), pg (v8.16.3), rate-limiter-flexible (v7.2.0), raw-body (v3.0.1), samlify (v2.10.1), sharp (v0.34.3), turndown (v7.2.1)
- Improved: Upgrade NodeJS to v24 (#13701 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Upgrade koa to v2.16.3 (#13626 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Cannot login with SAML when already logged in on the browser (#13368)
- Fixed: Fix items can be incorrectly unshared on conflicting update (#13691) (#13686 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix password fields are always disabled (#13401) (#13400 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix report service fails when there are a very large number of items to be processed (#13721 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fix slow delta queries (#13639)
- Fixed: Make server less likely to generate non-unique SSO codes (#13501) (#13490 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))

## [server-v3.4.4](https://github.com/laurent22/joplin/releases/tag/server-v3.4.4) - 2025-09-25T13:19:10Z

- Improved: Clean-up SAML login section (4cb6b01)
- Improved: Pin pm2-logrotate version to prevent supply chain attacks (#13235)
- Improved: Provide more logging information for each request to help debugging issues (1ef8fd5)
- Improved: Updated packages @rollup/plugin-commonjs (v28.0.6), form-data (v4.0.3), glob (v11.0.3), node-mocks-http (v1.17.2), pg (v8.16.2), sass (v1.93.0), style-to-js (v1.1.17)
- Improved: Use "lax" cookies when using external authentication like SAML or LDAP (6705712)

## [server-v3.4.3](https://github.com/laurent22/joplin/releases/tag/server-v3.4.3) - 2025-09-09T08:47:12Z

- Improved: Remove the need to install pm2-logrotate on startup so that image can work in a closed environment (#13149)
- Improved: Updated packages pg (v8.15.6), sass (v1.87.0), sharp (v0.34.2)
- Fixed: Fix unique constraint error when multiple `createSharedFolderUserItems` are run concurrently (#13112 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Improve handling of concurrent deletion requests for the same item (#13092) (#12984 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Not handling correctly non JSON error responses from Transcribe (#12986) (#12983 by [@pedr](https://github.com/pedr))

## [server-v3.4.2](https://github.com/laurent22/joplin/releases/tag/server-v3.4.2) - 2025-08-18T16:51:55Z

- New: Add transcribe functionality (#12670 by [@pedr](https://github.com/pedr))
- Improved: Trying to fix a request parsing error that can potentially crash the server (#12860)
- Improved: Updated packages @adobe/css-tools (v4.4.3), bulma (v1.0.4), glob (v11.0.2), jsdom (v26.1.0), ldapts (v7.4.0), mermaid (v11.6.0), sharp (v0.34.1)
- Fixed: Fix notebooks remain shared after being permanently deleted by the share owner (#12583 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Fixed: Fixed broken "Delete expired authentication codes" task (#12737)
- Fixed: Fixed incorrectly named database migration that prevents new migrations from being applied (91b0ea6)
- Fixed: Skip CORS check for SAML callback (#12948 by [@yuudi](https://github.com/yuudi))

## [server-v3.4.1](https://github.com/laurent22/joplin/releases/tag/server-v3.4.1) - 2025-07-17T09:28:41Z

- New: Add Joplin Server SAML support (#11865 by [@ttcchhmm](https://github.com/ttcchhmm))
- New: Added endpoint configuration for StorageDriverS3 (#12032 by [@forsaken628](https://github.com/forsaken628))
- Improved: Add CSS style for description list elements (#12158) (#12138 by [@pedr](https://github.com/pedr))
- Improved: Ensure shares are writable (#12651)
- Improved: Updated packages @adobe/css-tools (v4.4.2), @rollup/plugin-commonjs (v28.0.3), @rollup/plugin-node-resolve (v16.0.1), @rollup/plugin-replace (v6.0.2), bulma (v1.0.3), dayjs (v1.11.13), domutils (v3.2.2), form-data (v4.0.2), glob (v11.0.1), highlight.js (v11.11.1), jsdom (v25), katex (v0.16.22), koa (v2.16.1), ldapts (v7.3.3), license-checker-rseidelsohn (v4.4.2), mermaid (v11.4.1), nanoid (v3.3.9), node (v18.20.7), node-mocks-http (v1.16.2), nodemailer (v6.10.1), pg (v8.14.1), pm2 (v5.4.3), rate-limiter-flexible (v5.0.5), raw-body (v3), react, sass (v1.86.3), sharp (v0.33.5), standard (v17.1.2), style-to-js (v1.1.16), tesseract.js (v5.1.1), uuid (v11.1.0)
- Fixed: Prevent PM2 logs from accumulating in the image container (#12723) (#12721)
- Security: SAML: Update samlify to v2.10.0 (#12371 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))

## [server-v3.3.13](https://github.com/laurent22/joplin/releases/tag/server-v3.3.13) - 2025-03-30T18:28:47Z

- Improved: Buildx support for Docker images (#11582 by [@redrathnure](https://github.com/redrathnure))
- New: Added links to social networks (04fc634)
- Improved: Joplin Server Docker image for ARM64 (#12030)
- Fixed: Disable faulty dark theme to prevent published notes from being unreadable (#11910)

## [server-v3.3.4](https://github.com/laurent22/joplin/releases/tag/server-v3.3.4) - 2025-03-03T22:29:29Z

- Security: Improve request validation in default route (#11916 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator)) (CVE-2025-27409 discovered by @zonia3000)

## [server-v3.3.3](https://github.com/laurent22/joplin/releases/tag/server-v3.3.3) - 2025-02-23T19:06:59Z

- Security: Fixed patching user properties (12baa98) (CVE-2025-27134 discovered by @zonia3000)

## [server-v3.3.2](https://github.com/laurent22/joplin/releases/tag/server-v3.3.2) - 2025-02-19T22:00:04Z

- New: Add logging statement to evaluate the performance of the sharing service (1d6c1e4)
- New: Added more logging for sharing (2779a9c)
- Improved: Add task to delete events older than a week (#11372) (#9931 by Adrien Poupa)
- Improved: Allow self-signed certificate for ldap auth (#11531 by Ryan Crisanti)
- Improved: Optimise delta sync queries by optimising the underlying SQL query (4df0b9f)
- Improved: Updated packages @adobe/css-tools (v4.4.1), @rollup/plugin-commonjs (v25.0.8), @rollup/plugin-node-resolve (v15.2.4), @rollup/plugin-replace (v5.0.7), adm-zip (v0.5.16), async-mutex (v0.5.0), bulma (v1.0.2), compare-versions (v6.1.1), dayjs (v1.11.12), glob (v10.4.5), highlight.js (v11.10.0), jsdom (v24.1.1), katex (v0.16.11), koa (v2.15.3), ldapts (v7.1.0), markdown-it-ins (v4), markdown-it-sup (v2), node-mocks-http (v1.15.1), nodemailer (v6.9.14), pg (v8.12.0), pm2 (v5.4.2), rate-limiter-flexible (v5.0.3), react, sass (v1.77.8), sharp (v0.33.4), tesseract.js (v5.1.0), turndown (v7.2.0)
- Improved: Use node: 18 (bookworm) instead node:18-bullseye (#11554 by [@redrathnure](https://github.com/redrathnure))
- Fixed: Fix PostgreSQL version check failing on Windows Server because wrong regex (#11038) (#10532 by [@pedr](https://github.com/pedr))

## [server-v3.0.1](https://github.com/laurent22/joplin/releases/tag/server-v3.0.1) - 2024-07-25T15:21:56Z

- New: Add support for Postgres replication (a90e3e0)
- New: Add uploaded data size to report (e9e6d8a)
- New: Added report page (7ad3b34)
- Improved: Allow web client sync (#10775 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Avoid logging automated resource deletions (#10157 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Decrease maximum email and full_name sizes (#10303 by [@personalizedrefrigerator](https://github.com/personalizedrefrigerator))
- Improved: Improve log quality by increasing specificity of error (#10287 by [@pedr](https://github.com/pedr))
- Improved: Optimize delta change query to prevent timeouts on large datasets (89dfbe3)
- Improved: Prevent item size calculation task from failing when a user has been deleted (e6ec27a)
- Improved: Print a heartbeat message to log once per minute (916fa39)
- Improved: Updated packages @adobe/css-tools (v4.3.3), async-mutex (v0.4.1), chokidar (v3.6.0), follow-redirects (v1.15.6), glob (v10.3.12), jsdom (v23.2.0), koa (v2.15.2), ldapts (v7.0.9), moment (v2.30.1), node-mocks-http (v1.14.1), nodemailer (v6.9.8), pg (v8.11.5), pm2 (v5.3.1), react, sass (v1.71.0), sharp (v0.33.3), style-to-js (v1.1.12), tar (v6.2.1), tesseract.js (v5.0.5), turndown (v7.1.3)
- Improved: Use slave database for reports (cd0ff94)
- Fixed: Missing record validation before trying to add item to user (#10471) (#10118 by [@pedr](https://github.com/pedr))

## [server-v2.14.2](https://github.com/laurent22/joplin/releases/tag/server-v2.14.2) - 2024-01-18T17:22:42Z

- Improved: Check Postgres required version before starting the server (#9695)
- Improved: Display correct date and time on published notes (f38abc5)
- Improved: Optimise synchronisation by making delta call return whole items (5341501)
- Improved: Revert to Formidable v2 to avoid random crashes (be94939)
- Improved: Updated packages fs-extra (v11.2.0), knex (v3.1.0), ldapts (v7.0.7), rate-limiter-flexible (v3.0.6), react, sharp (v0.33.1), style-to-js (v1.1.10), tesseract.js (v5.0.3)

## [server-v2.14.1](https://github.com/laurent22/joplin/releases/tag/server-v2.14.1) - 2023-12-17T15:07:52Z

- Improved: Support including items with delta call to optimise sync (67a6870)
- Improved: Updated packages @rmp135/sql-ts (v1.18.1), mermaid (v10.6.1), nanoid (v3.3.7), node-cron (v3.0.3), rate-limiter-flexible (v3.0.4), react, style-to-js (v1.1.9), tesseract.js (v4.1.4)
- Fixed: Redirect user from login to home if already logged (#9415) (#9367 by [@pedr](https://github.com/pedr))

## [server-v2.13.5](https://github.com/laurent22/joplin/releases/tag/server-v2.13.5) - 2023-11-19T09:33:53Z

- Improved: Increase number of items that are returned during sync (767bf9f)
- Improved: Updated packages highlight.js (v11.9.0), ldapts (v7.0.6), sass (v1.69.5)
- Fixed: Fix severe performance issue for certain delta calls (f698068)
- Fixed: Fixed issue with sync not immediately returning all items in certain cases (87aeffa)

## [server-v2.13.4](https://github.com/laurent22/joplin/releases/tag/server-v2.13.4) - 2023-11-15T15:30:19Z

- New: Added LDAP authentication (#9150 by Marco Rombach)
- Improved: Updated packages mermaid (v10.5.1), nodemailer (v6.9.7), sass (v1.69.0)

## [server-v2.13.3](https://github.com/laurent22/joplin/releases/tag/server-v2.13.3) - 2023-11-01T16:29:32Z

- Improved: Automatically restarts the server when it crashes, with exponential back-off (0c8b475)
- Improved: Improve parsing of uploaded content and error handling (db88dfc)
- Improved: Updated packages katex (v0.16.9), nodemailer (v6.9.6), react, sass (v1.68.0)

## [server-v2.13.2](https://github.com/laurent22/joplin/releases/tag/server-v2.13.2) - 2023-10-19T19:49:44Z

- Improved: Significantly improve sync performances, especially when there are many changes (5986710)
- Improved: Updated packages compare-versions (v6.1.0), dayjs (v1.11.10), follow-redirects (v1.15.3), glob (v10.3.6), katex (v0.16.8), markdown-it (v13.0.2), node-mocks-http (v1.13.0), nodemailer (v6.9.5), nodemon (v3.0.1), react, sass (v1.66.1), sharp (v0.32.6), sprintf-js (v1.1.3), tar (v6.2.0), uuid (v9.0.1)
- Fixed: Fixed publishing logo (01f37df)

## [server-v2.13.1](https://github.com/laurent22/joplin/releases/tag/server-v2.13.1) - 2023-09-20T15:15:32Z

- New: Add Joplin Server and Joplin Cloud favicons (1b00445)
- New: Add function to get db default value (6962ba1)
- New: Add support for separate admin instance (d78ab16)
- Improved: Add a link to resend email verification email (#8650) (#7808 by [@hubert](https://github.com/hubert))
- Improved: Allow any account to share with any other account (13c4eba)
- Improved: By default, sort user deletion in descending order (68ffdc5)
- Improved: Disallow loading env file that contains duplicate keys (9d16dd2)
- Improved: Do not allow the server to start if a migration needs to be applied (1acbb5d)
- Improved: Ensure that server does not crash when trying to start a task that is already running (5ed3d94)
- Improved: Remove event-based services (c718706)
- Improved: Removed obsolete node-env-file dependency (c0501fc)
- Improved: Set db default value in exported schema (6cdb1a7)
- Improved: Support setting an instance name (36e9e0a)
- Improved: Throwing an error if the password being saved already seems to be hashed (#8637 by [@pedr](https://github.com/pedr))
- Improved: Updated packages @rmp135/sql-ts (v1.18.0), buildTools, dayjs (v1.11.9), gettext-parser (v7.0.1), glob (v10.3.4), jquery (v3.7.1), jsdom (v22.1.0), knex (v2.5.1), markdown-it-multimd-table (v4.2.3), nodemailer (v6.9.4), pg (v8.11.3), rate-limiter-flexible (v2.4.2), react, sass (v1.65.1), sharp (v0.32.5), word-wrap (v1.2.5)
- Improved: Upgraded Formidable parsing library (a04654a)
- Fixed: Searching for user should be case insensitive (#8682) (#8307 by [@hubert](https://github.com/hubert))
- Fixed: Sorting users by "total size" leads to a crash (#8680) (#8308 by [@hubert](https://github.com/hubert))

## [server-v2.12.1](https://github.com/laurent22/joplin/releases/tag/server-v2.12.1) - 2023-07-13T10:23:24Z

- New: Add yarn patches to Docker image (e91e38c)
- Improved: Updated packages @rmp135/sql-ts (v1.17.0), clean-html (v2), dayjs (v1.11.8), glob (v10.2.7), jquery (v3.7.0), pg (v8.11.0), standard (v17.1.0)

## [server-v2.11.2](https://github.com/laurent22/joplin/releases/tag/server-v2.11.2) - 2023-06-20T08:40:54Z

- Improved: Allow giving a different version number to forks (091eff9)
- Improved: Improve performance and reliability when adding an item (17888a2)
- Improved: Process orphaned items (84b130e)
- Improved: Updated packages @koa/cors (v4), aws, buildTools, domhandler (v5), domutils (v3.1.0), formidable (v3), highlight.js (v11.8.0), jsdom (v21.1.2), markdown-it-multimd-table (v4.2.2), nodemailer (v6.9.3), sass (v1.62.1), sharp (v0.32.1), tar (v6.1.15), yargs (v17.7.2)
- Fixed: Fixed copyright year (a7e185e)

## [server-v2.11.1](https://github.com/laurent22/joplin/releases/tag/server-v2.11.1) - 2023-05-15T17:16:13Z

- Improved: Allow setting NTP server using NTP_SERVER env variable (#8153)
- Improved: Improved handling of items with duplicate IDs (a0b707c)
- Improved: Updated packages aws, fs-extra (v11.1.1), jquery (v3.6.4), jsdom (v21.1.1), koa (v2.14.2), markdown-it-multimd-table (v4.2.1), nanoid (v3.3.6), node-mocks-http (v1.12.2), nodemon (v2.0.22), pg (v8.10.0), reselect (v4.1.8), sass (v1.60.0), sharp (v0.32.0), sqlite3 (v5.1.6), turndown (v7.1.2)

## [server-v2.10.11](https://github.com/laurent22/joplin/releases/tag/server-v2.10.11) - 2023-03-17T17:50:13Z

- Improved: Updated packages nodemon (v2.0.21)

## [server-v2.10.10](https://github.com/laurent22/joplin/releases/tag/server-v2.10.10) - 2023-03-09T14:37:07Z

- Improved: Clean up share logic (107f2e1)

## [server-v2.10.8](https://github.com/laurent22/joplin/releases/tag/server-v2.10.8) - 2023-02-09T18:24:27Z

- Fixed: Fixed sharing issue when a user no longer has a user item associated with their account (293f621)

## [server-v2.10.7](https://github.com/laurent22/joplin/releases/tag/server-v2.10.7) - 2023-02-09T15:57:31Z

- Fixed: Fixed sharing issue for changes that are associated with deleted items (05c17fb)

## [server-v2.10.6](https://github.com/laurent22/joplin/releases/tag/server-v2.10.6) - 2023-02-06T19:01:36Z

- New: Add in ability to use Postgres connection string in configuration (#6836 by [@halkeye](https://github.com/halkeye))
- Fixed: Fixed issue when an item is associated with a share that no longer exists (ba5f0bc)

## [server-v2.10.5](https://github.com/laurent22/joplin/releases/tag/server-v2.10.5) - 2022-12-26T12:09:13Z

- Fixed: Fixed regression that would prevent styles from being loaded in published notes (#7525)

## [server-v2.10.4](https://github.com/laurent22/joplin/releases/tag/server-v2.10.4) - 2022-12-18T16:02:06Z

- Fixed: Fixed regression introduced by form-parse lib update (#7463)

## [server-v2.10.3](https://github.com/laurent22/joplin/releases/tag/server-v2.10.3) - 2022-12-15T23:32:16Z

- Upgraded packages for performance and security improvements.

## [server-v2.9.7](https://github.com/laurent22/joplin/releases/tag/server-v2.9.7) - 2022-11-05T16:51:39Z

- Improved: Allow enabling and disabling tasks (1379c9c)
- Improved: Allow searching user by email or name (1cfbefb)
- Improved: Fail-safe when trying to delete a non-disabled account (21883b4)
- Improved: Paginate users (8ac8d53)
- Improved: Refactor table structure (8ea6d89)
- Improved: Update sender email (bf92ee7)
- Improved: Upgrade Koa framework to 2.13.4 (dc92546)
- Improved: Upgrade to Node 18 (f34078b)
- Improved: When re-activating an account, remove it from the deletion queue (bbc4228)
- Fixed: Fixed account activation logic (ccf5d20)

## [server-v2.9.5](https://github.com/laurent22/joplin/releases/tag/server-v2.9.5) - 2022-10-11T10:44:01Z

- New: Add support for sidebar in user pages (053dbab)
- Improved: Automatically delete expired sessions (d5dfecc)
- Improved: Cannot sort user deletions by email (8e18024)
- Improved: Do not make checkboxes in published notes clickable (cb637e8)
- Improved: Improve admin email UI (e3c9bcb)
- Improved: Process user deletions once an hour (f99b8df)
- Improved: Use apt to install tini to enable multi-platform support (#6097 by Erik Thomsen)
- Fixed: Could not manually start task (#6491)
- Fixed: Fixed Unsupported File Type error when sharing certain notes (#6531)
- Fixed: Fixed removal of user deletion tasks (8f8cc12)
- Fixed: Fixed sidebar menu selection (422a5bf)
- Fixed: Fixed user deletion schedule (bfe5ee8)
- Fixed: Published note must be scrollable when it contains a large table (#6370)

## [server-v2.7.4](https://github.com/laurent22/joplin/releases/tag/server-v2.7.4) - 2022-02-02T19:23:34Z

- New: Add task to automate deletion of disabled accounts (1afcb27)
- Improved: Always display Help link even when not logged in (00163f5)
- Improved: Call server start command directly, without going through npm (c185f00)
- Improved: Disable session expiration logic for now (4c11bbf)
- Improved: Enabled task to automatically delete sessions every 6 hours (69170dd)
- Improved: Fixed handling of mailer security settings, and changed env variable name MAILER_SECURE =&gt; MAILER_SECURITY, and default port 587 =&gt; 465 (Breaking change) (#5222)
- Improved: Improved env variable validation and support true-false as boolean values (fd322ed)
- Improved: Improved string localization in views (98bfb65)
- Improved: Make page wider only when displaying admin pages (df9c460)
- Improved: Move admin pages under /admin (#6006)
- Improved: Put admin pages under /admin (09cbe3c)
- Improved: Remove unneeded CSS file (9dbf5e0)
- Improved: Set NODE_ENV to "production" in Docker image (ed0f0fa)
- Improved: Set a timestamp when disabling a user (2f7ab7e)
- Improved: Simplify Docker image (#6010)
- Improved: Temporarily save user info before deleting account (68469bc)
- Improved: View sent emails from admin dashboard (f5f7981)
- Fixed: Fixed sharing notebook with a user that does not have E2EE enabled (#5958)
- Fixed: Use multi-stage builds and smaller base image (#6048) (#5397 by [@aaron](https://github.com/aaron))

## [server-v2.7.3](https://github.com/laurent22/joplin/releases/tag/server-v2.7.3) - 2021-12-29T13:35:12Z

- Improved: Allow deleting complete user data (#5824)
- Improved: Changed ID length from 32 to 22 characters (e9ce3d1)
- Improved: Disable logs and items pages for end-user (83a46e5)
- Improved: Display NTP server domain and port when there is an error, and display message when NTP check is skipped (4a1bc07)
- Improved: Increase default MAX_TIME_DRIFT to 2000 (35f684a)
- Improved: Setup localisation (aa42ceb)

## [server-v2.6.14](https://github.com/laurent22/joplin/releases/tag/server-v2.6.14) - 2021-12-02T16:29:54Z

- Improved: Improved storage command (122afd6)

## [server-v2.6.13](https://github.com/laurent22/joplin/releases/tag/server-v2.6.13) - 2021-11-29T18:41:28Z

- New: Added command to delete database item content (01048f5)
- Improved: Allow disabling NTP time drift check (dc67eac)
- Improved: Do not set the SMTP auth option when user or password are not set (#5791 by [@MovingEarth](https://github.com/MovingEarth))
- Improved: Increase default MAX_TIME_DRIFT to 100ms (8e54a65)
- Improved: Optimise reading from external storage when fallback driver is not present (4fecb08)
- Improved: Remove unique constraint errors from the log when they are already handled by the application (a6884a2)
- Improved: Retry NTP request up to three times when it fails (7eb1d89)

## [server-v2.6.12](https://github.com/laurent22/joplin/releases/tag/server-v2.6.12) - 2021-11-23T16:30:27Z

- New: Added task to compress changes older than 6 months (75f7296)
- Improved: Allow specifying a max content size when importing content to new storage (080c3cc)
- Improved: Check for time drift when the server starts (#5738)
- Improved: Display more debug info in error log (3716972)
- Improved: Display more detailed error messages on SQL query errors (42a4edb)
- Improved: Perform storage checks before starting services (16d5047)
- Fixed: Fixed HandleOversizedAccounts task interval (fc419d9)

## [server-v2.6.11](https://github.com/laurent22/joplin/releases/tag/server-v2.6.11) - 2021-11-14T17:14:51Z

- Improved: Prevent large data blobs from crashing the application (5eb3a92)

## [server-v2.6.10](https://github.com/laurent22/joplin/releases/tag/server-v2.6.10) - 2021-11-13T12:47:53Z

- Improved: Improved storage migration error handling, and improved storage test units (5a41d80)
- Improved: Rename "ReadOnly" mode to "ReadAndClear" to avoid any confusion (5cd4537)

## [server-v2.6.9](https://github.com/laurent22/joplin/releases/tag/server-v2.6.9) - 2021-11-11T16:38:00Z

- Improved: Hide more credentials from the log (73137cf)
- New: Added command to test a storage connection (c6dec0a)
- New: Added command to migrate content to different storage (005f720)

## [server-v2.6.5](https://github.com/laurent22/joplin/releases/tag/server-v2.6.5) - 2021-11-10T12:07:50Z

- Improved: Allow storing item content in database, filesystem or S3 (depending on config) (#5602)

## [server-v2.6.3](https://github.com/laurent22/joplin/releases/tag/server-v2.6.3) - 2021-11-08T15:20:41Z

- New: Add support for sharing notes when E2EE is enabled (#5529)
- Improved: Disable mailer service if no-reply email is not set (ce5c5d6)
- Improved: Display latest migration name after auto-migration (7ad73df)
- Improved: Immediately ask user to set password after Stripe checkout (9e1cb9d)
- Improved: Set resource content size when viewing published note (70d5c7a)

## [server-v2.6.2](https://github.com/laurent22/joplin/releases/tag/server-v2.6.2) - 2021-11-03T12:54:38Z

- New: Add support for faster built-in sync locks (#5662)
- Improved: Improved env variable handling to make it self documenting and enforce type checking (b5d792c)
- Improved: Improved logging and rendering of low level middleware errors (3704413)

## [server-v2.5.10](https://github.com/laurent22/joplin/releases/tag/server-v2.5.10) - 2021-11-02T14:45:54Z

- New: Add unique constraint on name and owner ID of items table (f7a18ba)
- Fixed: Fixed issue that could cause server to return empty items in some rare cases (99ea4b7)

## [server-v2.5.9](https://github.com/laurent22/joplin/releases/tag/server-v2.5.9) - 2021-10-28T19:43:41Z

- Improved: Remove session expiration for now (4a2af32)

## [server-v2.5.8](https://github.com/laurent22/joplin/releases/tag/server-v2.5.8) - 2021-10-28T16:07:23Z

- New: Added item owner ID, and allow disabling db auto-migrations (b655f27)
- Fixed: Fixed Stripe portal page redirection (9ba90b5)
- Fixed: Fixed items.owner_id migration (a753429)
- Fixed: Fixed display of latest migration in startup log (#5627 by [@KowalskiPiotr98](https://github.com/KowalskiPiotr98))
- Improved: Moved CLI commands to separate files (dca13b3)
- Improved: Delete all sessions when a password is changed or reset (b497177)
- Improved: Expire sessions after 12 hours (0ada1df)
- Improved: Improved task service log entries (bc5a853)
- Improved: Run oversized account task more frequently (2f09f88)

## [server-v2.5.5](https://github.com/laurent22/joplin/releases/tag/server-v2.5.5) - 2021-10-23T20:58:37Z

- New: Added tool to delete old changes (169b585)
- Fixed: Fixed issue when a notebook is shared, then unshared, then shared again (47fc51e)

## [server-v2.5.2](https://github.com/laurent22/joplin/releases/tag/server-v2.5.2) - 2021-10-07T13:36:27Z

- New: Add support for promotion codes (5b58811)
- Improved: Sort flags by date (31efc9b)
- Fixed: Fixed links in published notes (#5507)

## [server-v2.5.1](https://github.com/laurent22/joplin/releases/tag/server-v2.5.1) - 2021-09-29T15:52:34Z

- New: Add support for events and use them to track background tasks (79d1ad7)
- Improved: Allow manually deleting a user flag (3a11885)
- Improved: Also clear admin session ID on logout after impersonating a user (24945a0)
- Improved: Correctly attach Stripe sub to Joplin Server sub when it is recreated from Stripe (5da820a)
- Improved: Display banner when an account is disabled and provide reason (8c9331c)
- Improved: Only disable API access when an account is disabled (6fec2a9)
- Improved: Remove AccountOverLimit flag from accounts that are now below the limit (5de5370)
- Improved: Send reminder email every time a payment fails (2dd8045)

## [server-v2.4.11-beta](https://github.com/laurent22/joplin/releases/tag/server-v2.4.11-beta) - 2021-09-26T17:10:57Z

- Improved: Do not allow accepting share more than once (57a1d03)
- Fixed: Fixed Stripe checkout when a coupon is used (c45f961)

## [server-v2.4.10-beta](https://github.com/laurent22/joplin/releases/tag/server-v2.4.10-beta) (Pre-release) - 2021-09-25T19:07:05Z

- Improved: Improved share service reliability and optimised performance (0175348)
- Security: Implement clickjacking defence (e3fd34e)

## [server-v2.4.9](https://github.com/laurent22/joplin/releases/tag/server-v2.4.9-beta) - 2021-09-22T16:31:23Z

- New: Add support for changing user own email (63e88c0)
- Improved: Allow an admin to impersonate a user (03b4b6e)
- Improved: Allow entering coupon code on Stripe checkout page (4577c9c)
- Improved: Clear cookie when account has been deleted to allow viewing login page again (061761f)
- Improved: Exclude certain queries from slow log (4e70ca6)
- Improved: Handle Joplin Cloud failed subscription payments (a6b1cff)
- Improved: Improved support for background tasks and added admin UI to view them (cd877f6)
- Improved: Improved user list page (4d38397)
- Improved: Link to Joplin Cloud signup page on login page (d850eed)
- Improved: Manage subscription entirely from Stripe (7fac194)
- Improved: Redirect to user page after changing a user (c91d4bd)
- Improved: Rename admin button "Send reset password email" to more correct "Send account information email" (37d446b)
- Improved: Sync deleted items first to allow fixing oversized accounts (43c594b)
- Fixed: Fixed calculating total item size after an item has been deleted (024967c)

## [server-v2.4.8](https://github.com/laurent22/joplin/releases/tag/server-v2.4.8-beta) - 2021-09-15T22:16:59Z

- New: Added support for app level slow SQL query log (5e8b742)

## [server-v2.4.7](https://github.com/laurent22/joplin/releases/tag/server-v2.4.7-beta) - 2021-09-15T15:58:46Z

- Improved: Improve flag logic (c229821)
- Fixed: Fixed handling of brute force limiter by getting correct user IP (3ce947e)

## [server-v2.4.6](https://github.com/laurent22/joplin/releases/tag/server-v2.4.6-beta) - 2021-09-14T15:02:21Z

- New: Add link to Stripe subscription page to manage payment details (4e7fe66)
- New: Add transaction info to debug deadlock issues (01b653f)

## [server-v2.4.3](https://github.com/laurent22/joplin/releases/tag/server-v2.4.3-beta) - 2021-09-02T17:49:11Z

- New: Added Help page for Joplin Cloud (6520a48)
- New: Added icon next to profile button (5805a41)
- Improved: Display note title as page title when sharing note (82331c9)
- Fixed: Fixed calculation of max sizes for Postgres (93a4ad0)

## [server-v2.4.2](https://github.com/laurent22/joplin/releases/tag/server-v2.4.2) - 2021-08-28T17:45:41Z

- New: Add request rate limiter on session and login end points (543413d)
- New: Add support for user flags (82b157b)
- New: Added commands to control db migrations - list, down, up (2c79ce2)
- Improved: Display user flags in profile when logged in as admin (4394329)
- Improved: Handle flags for accounts over limit (6e087bc)
- Improved: Increase cookies security - set HttpOnly, Secure and SameSite flags (bcadb36)
- Improved: No longer install vim into the image (#5337 by [@piotrb](https://github.com/piotrb))
- Improved: Re-enable account when new subscription is associated with it (ac82e4b)
- Improved: Switch to node:16-bullseye base image (#5202 by [@piotrb](https://github.com/piotrb))
- Fixed: Prevent crash when returning too many rows using SQLite (1efe3d3)
- Fixed: Filenames with non-ascii characters could not be downloaded from published note (#5328)
- Fixed: Fix missing CSS file error (#5309 by [@whalehub](https://github.com/whalehub))
- Fixed: Fixed second duration (c7421df)

## [server-v2.3.7](https://github.com/laurent22/joplin/releases/tag/server-v2.3.7-beta) - 2021-08-13T21:20:17Z

- Fixed: Fix migrations (a9961ae)

## [server-v2.3.6](https://github.com/laurent22/joplin/releases/tag/server-v2.3.6-beta) - 2021-08-13T20:59:41Z

- Fixed: Fix migrations (f518549)

## [server-v2.3.5](https://github.com/laurent22/joplin/releases/tag/server-v2.3.5-beta) - 2021-08-13T18:01:20Z

- Fixed: Fixed pagination link styling (d42d181)

## [server-v2.3.4](https://github.com/laurent22/joplin/releases/tag/server-v2.3.4-beta) - 2021-08-13T16:56:17Z

- Improved: Allow setting email key to prevent the same email to be sent multiple times (391204c)
- Improved: Clarify beta transition message (c4fcfec)
- Improved: Disable upload for accounts with subscription failed payments (f14c74d)
- Improved: Re-enable account when subscription is paid (4b5318c)
- Improved: Set better filename and mime type for files downloaded via published notes (#5286)
- Fixed: Fixed publishing of notes with HTML markup type (97726b0)
- Fixed: Fix regression (6359c9c)
- Fixed: Fixed layout of notes on mobile devices (#5269)

## [server-v2.2.11](https://github.com/laurent22/joplin/releases/tag/server-v2.2.11-beta) - 2021-08-03T18:48:00Z

- Improved: Disable beta account once expired (785248b)
- Improved: Handle beta user upgrade (8910c87)
- Improved: Prevent duplicate Stripe subscriptions and improved Stripe workflow testing (6ac22ed)
- Fixed: Fixed support emails (724aa72)

## [server-v2.2.10](https://github.com/laurent22/joplin/releases/tag/server-v2.2.10) - 2021-08-01T10:04:53Z

- Improved: Allows providing a coupon when creating the Stripe checkout session (b5b6111)

## [server-v2.2.9](https://github.com/laurent22/joplin/releases/tag/server-v2.2.9-beta) - 2021-07-31T13:52:53Z

- New: Add Docker major, minor and beta version tags (#5237 by [@JackGruber](https://github.com/JackGruber))
- New: Add support for Stripe yearly subscriptions (f2547fe)
- Improved: Improve installation instructions (53b4d7a)
- Fixed: Fixed certain URLs (282f782)
- Fixed: Published notes that contain non-alphabetical characters could end up being truncated (#5229)

## [server-v2.2.8](https://github.com/laurent22/joplin/releases/tag/server-v2.2.8-beta) - 2021-07-24T16:55:58Z

- New: Added form tokens to prevent CSRF attacks (CVE-2021-23431) (19b45de)
- Improved: Allow admin to change Stripe subscription (75a421e)
- Improved: Allow enabling or disabling a user. Handle cancelling subscription. (27c3cbd)
- Improved: Allow user to upgrade account (e83ab93)
- Improved: Allow users to cancel Stripe subscription (b7e9848)
- Improved: Clarify error message when user info cannot be saved (4567b78)
- Improved: Explain how to use Joplin Server with a Joplin app (3f993af)
- Improved: Handle Stripe webhook receiving multiple times the same event (252d069)
- Improved: Make sure email URLs are displayed as clickable links (7245aea)
- Improved: Moved email templates to separate files (6a93cb2)
- Improved: Set default of env SUPPORT_EMAIL to "SUPPORT_EMAIL" to make it clear it needs to be set (92520e5)

## [server-v2.2.7](https://github.com/laurent22/joplin/releases/tag/server-v2.2.7-beta) - 2021-07-11T17:31:42Z

- New: Added support for resetting user password (62b6198)
- Improved: Check password complexity (240cb35)
- Improved: Disallow changing email address until a secure solution to change it is implemented (f8d2c26)
- Fixed: Fixed mail queue as some emails were not being processed (89f4ca1)

## [server-v2.2.6](https://github.com/laurent22/joplin/releases/tag/server-v2.2.6-beta) - 2021-07-09T15:57:47Z

- New: Add Docker image labels (#5158 by [@JackGruber](https://github.com/JackGruber))
- Fixed: Fixed change processing logic (5a27d4d)
- Fixed: Fixed styling of shared note (6c1a6b0)

## [server-v2.2.5](https://github.com/laurent22/joplin/releases/tag/server-v2.2.5-beta) - 2021-07-03T21:40:37Z

- Improved: Make app context immutable and derive the per-request context properties from it (e210926)

## [server-v2.2.4](https://github.com/laurent22/joplin/releases/tag/server-v2.2.4-beta) - 2021-07-03T21:10:29Z

- Fixed: Fixed issue with user sessions being mixed up (238cc86)

## [server-v2.2.3](https://github.com/laurent22/joplin/releases/tag/server-v2.2.3-beta) - 2021-07-03T19:38:36Z

- Fixed: Fixed size of a database field (264f36f)

## [server-v2.2.2](https://github.com/laurent22/joplin/releases/tag/server-v2.2.2-beta) - 2021-07-03T18:28:35Z

- Improved: Improved logging and reliability of cron tasks (d99c34f)
- Improved: Only emit "created" event when new user is saved (8883df2)

## [server-v2.2.1](https://github.com/laurent22/joplin/releases/tag/server-v2.2.1-beta) - 2021-07-03T15:41:32Z

- New: Add support for account max total size (b507fbf)
- Improved: Display max size info in dashboard (3d18514)
- Improved: Hide "Is Admin" from dashboard (7447793)
- Improved: Moved Joplin-specific context properties under its own namespace (bfa7ea7)
- Improved: Normalize email addresses before saving them (427218b)
- Improved: Remove dangerous "Delete all" button for now (125af75)

## [server-v2.1.6](https://github.com/laurent22/joplin/releases/tag/server-v2.1.6-beta) - 2021-06-24T10:01:46Z

- Fixed: Fixed accessing main website (Regression) (f868797)

## [server-v2.1.5](https://github.com/laurent22/joplin/releases/tag/server-v2.1.5-beta) - 2021-06-24T08:26:38Z

- New: Add support for X-API-MIN-VERSION header (51f3c00)

## [server-v2.1.4](https://github.com/laurent22/joplin/releases/tag/server-v2.1.4-beta) - 2021-06-24T07:26:03Z

- Improved: Split permission to share note or folder (0c12c7f)
- Fixed: Fixed handling of max item size for encrypted items (112157e)
- Fixed: Fixed transaction locking issue when a sub-transaction fails (12aae48)

## [server-v2.1.3](https://github.com/laurent22/joplin/releases/tag/server-v2.1.3-beta) - 2021-06-19T14:15:06Z

- New: Add support for uploading multiple items in one request (3b9c02e)

## [server-v2.1.1](https://github.com/laurent22/joplin/releases/tag/server-v2.1.1) - 2021-06-17T17:27:29Z

- New: Added account info to dashboard and title to pages (7f0b3fd)
- New: Added way to batch requests (currently disabled) (c682c88)
- New: Added way to debug slow queries (e853244)
- Improved: Hide Reset Password button when creating new users (ac03c08)
- Improved: Sort users by name, then email (65c3d01)

## [server-v2.0.14](https://github.com/laurent22/joplin/releases/tag/server-v2.0.14) - 2021-06-17T08:52:26Z

- Improved: Allow sending reset password email from admin UI (479237d)
- Improved: Tokens would expire too soon (6ae0e84)

## [server-v2.0.13](https://github.com/laurent22/joplin/releases/tag/server-v2.0.13) - 2021-06-16T14:28:20Z

- Improved: Allow creating a new user with no password, which must be set via email confirmation (1896549)
- Improved: Allow creating a user with a specific account type from admin UI (ecd1602)
- Fixed: Fixed error message when item is over the limit (ea65313)
- Fixed: Fixed issue with user not being able to modify own profile (3c18190)

## [server-v2.0.12](https://github.com/laurent22/joplin/releases/tag/server-v2.0.12) - 2021-06-15T16:24:42Z

- Fixed: Fixed handling of user content URL (31121c8)

## [server-v2.0.11](https://github.com/laurent22/joplin/releases/tag/server-v2.0.11) - 2021-06-15T11:41:41Z

- New: Add navbar on login and sign up page (7a3a208)
- New: Added option to enable or disable stack traces (5614eb9)
- Improved: Handle custom user content URLs (a36b13d)
- Fixed: Fixed error when creating user (594084e)

## [server-v2.0.9](https://github.com/laurent22/joplin/releases/tag/server-v2.0.9-beta) - 2021-06-11T16:49:05Z

- New: Add navbar on login and sign up page (7a3a208)
- New: Added option to enable or disable stack traces (5614eb9)
- Improved: Handle custom user content URLs (a36b13d)
- Fixed: Fixed error when creating user (594084e)

## [server-v2.0.6](https://github.com/laurent22/joplin/releases/tag/server-v2.0.6) - 2021-06-07T17:27:27Z

- New: Add Stripe integration (770af6a)
- New: Add request duration to log (c8d7ecb)
- New: Add terms and privacy page (db7b802)
- New: Added way to disable signup page, and added links between signup and login pages (75d79f3)
- Improved: Check share ID when uploading a note (3c41b45)
- Improved: Load shared user content from correct domain (de45740)

## [server-v2.0.5](https://github.com/laurent22/joplin/releases/tag/server-v2.0.5) - 2021-06-02T08:14:47Z

- New: Add version number on website (0ef7e98)
- New: Added signup pages (41ed66d)
- Improved: Allow disabling item upload for a user (f8a26cf)

## [server-v2.0.4](https://github.com/laurent22/joplin/releases/tag/server-v2.0.4) - 2021-05-25T18:33:11Z

- Fixed: Fixed Item and Log page when using Postgres (ee0f237)

## [server-v2.0.3](https://github.com/laurent22/joplin/releases/tag/server-v2.0.3) - 2021-05-25T18:08:46Z

- Fixed: Fixed handling of request origin (12a6634)

## [server-v2.0.2](https://github.com/laurent22/joplin/releases/tag/server-v2.0.2) - 2021-05-25T19:15:50Z

- New: Add mailer service (ed8ee67)
- New: Add support for item size limit (6afde54)
- New: Added API end points to manage users (77b284f)
- Improved: Allow enabling or disabling the sharing feature per user (daaaa13)
- Improved: Allow setting the path to the SQLite database using SQLITE_DATABASE env variable (68e79f1)
- Improved: Allow using a different domain for API, main website and user content (83cef7a)
- Improved: Generate only one share link per note (e156ee1)
- Improved: Go back to home page when there is an error and user is logged in (a24b009)
- Improved: Improved Items table and added item size to it (7f05420)
- Improved: Improved log table too and made it sortable (ec7f0f4)
- Improved: Make it more difficult to delete all data (b01aa7e)
- Improved: Redirect to correct page when trying to access the root (51051e0)
- Improved: Use external directory to store Postgres data in Docker-compose config (71a7fc0)
- Fixed: Fixed /items page when using Postgres (2d0580f)
- Fixed: Fixed bug when unsharing a notebook that has no recipients (6ddb69e)
- Fixed: Fixed deleting a note that has been shared (489995d)
- Fixed: Make sure temp files are deleted after upload is done (#4540)

## [server-v2.0.1](https://github.com/laurent22/joplin/releases/tag/server-v2.0.1) - 2021-05-14T13:55:45Z

- New: Add support for sharing notes via a link (ccbc329)
- New: Add support for sharing a folder (#4772)
- New: Added log page to view latest changes to files (874f301)
- Fixed: Prevent new user password from being hashed twice (76c143e)
- Fixed: Fixed crash when rendering note with links to non-existing resources or notes (07484de)
- Fixed: Fixed error handling when no session is provided (63a5bfa)
- Fixed: Fixed uploading empty file to the API (#4402)

## [server-v1.7.2](https://github.com/laurent22/joplin/releases/tag/server-v1.7.2) - 2021-01-24T19:11:10Z

- Fixed: Fixed password hashing when changing password
- Improved: Many other internal changes for increased reliability
