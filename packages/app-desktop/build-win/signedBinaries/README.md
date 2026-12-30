# Pre-signed Windows binaries

Every eSigner signature is billed, so `sign.js` doesn't sign third-party binaries that are the same in every build (`elevate.exe` from the electron-builder NSIS bundle, `7za.exe` from `7zip-bin`). Instead it looks in this folder for a file named `<sha256 of the unsigned file>.exe` and uses it in place of the unsigned file. If there's no match, the file is signed with eSigner as usual.

## Updating

`yarn releaseDesktop` keeps this folder up to date by running `packages/tools/updateSignedBinaries.ts`, which can also be run on its own with `node packages/tools/updateSignedBinaries.js`. It:

- Removes signed copies that no longer match the current binaries.
- For a binary without a signed copy, searches the latest releases of the same series (e.g. `v3.8.*`), drafts included, for a copy that CI already signed. Its signature is attached to the unsigned file and kept only if [osslsigncode](https://github.com/mtrojnar/osslsigncode) verifies it.

When a binary changes, the first release that includes it signs it with eSigner, and the next release adds it here. This requires `7z` and `osslsigncode` (both available on Homebrew). Without them, the missing binaries are signed by CI.
