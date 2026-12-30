# Passkeys

A passkey lets you log in to [Joplin Cloud](https://joplincloud.com) with your fingerprint, face or device PIN, instead of your password. You also won't be asked for a [multi-factor authentication](https://github.com/laurent22/joplin/blob/dev/readme/apps/mfa.md) code, since a passkey already requires both your device and a way to unlock it.

Passkeys are currently only supported on Joplin Cloud.

## How to add a passkey

- Log in to the website and open your profile
- Go to the **Passkeys** section and click **Manage passkeys**
- Enter your current password
- Click **Add a passkey** and follow the instructions shown by your browser

You can add several passkeys, for example one for each of your devices. You will receive an email each time one is added.

A passkey is named after the password manager or device that created it, when it is known. To give it another name, click **Rename** next to it.

## How to log in with a passkey

On the login page, click **Sign in with a passkey**. You don't need to enter your email.

## How to remove a passkey

- Open your profile, go to the **Passkeys** section and click **Manage passkeys**
- Enter your current password, then click **Remove** next to the passkey

This removes the passkey from your account. You may also want to delete it from the device or password manager where it is saved.

## When your passkeys are removed

All your passkeys are removed when your password is changed or reset, and when you enable multi-factor authentication. This ensures that if someone else had access to your account, they cannot keep using it with a passkey they added. You can add your passkeys again afterwards.

## Connecting the Joplin applications

The applications open the Joplin Cloud website for you to log in, so you can use a passkey there.
