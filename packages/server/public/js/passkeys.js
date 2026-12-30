/* global SimpleWebAuthnBrowser */

function showPasskeyError(message) {
	const element = document.querySelector('.passkey-error');
	element.textContent = message;
	element.classList.toggle('is-hidden', !message);
}

async function fetchPasskeyOptions(url, formData) {
	const response = await fetch(url, { method: 'POST', body: formData });

	let result = null;
	try {
		result = await response.json();
	} catch (error) {
		throw new Error('Unexpected response from the server. Please reload the page and try again.');
	}

	// CSRF tokens can only be used once
	if (result.csrfToken) {
		for (const input of document.querySelectorAll('input[name="_csrf"]')) input.value = result.csrfToken;
	}

	if (result.error) throw new Error(result.error);
	return result.options;
}

function passkeyErrorMessage(error) {
	// Browsers use the same error when the user cancels, when the request times out, and when there is no passkey
	if (error.name === 'NotAllowedError') return 'The request was cancelled or timed out. Please try again.';
	if (error.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
	return error.message;
}

// Submits the form normally once the browser has provided the passkey response, so that the server can redirect
function setupPasskeyForm(form, getResponse) {
	const button = form.querySelector('button');

	// When going back to this page, the browser may restore it as it was when the form was submitted
	window.addEventListener('pageshow', () => {
		button.disabled = false;
		form.querySelector('input[name="passkeyResponse"]')?.remove();
	});

	form.addEventListener('submit', async (event) => {
		event.preventDefault();
		showPasskeyError('');
		button.disabled = true;

		try {
			const optionsJSON = await fetchPasskeyOptions(form.dataset.optionsUrl, new FormData(form));
			const response = await getResponse({ optionsJSON });
			const input = document.createElement('input');
			input.type = 'hidden';
			input.name = 'passkeyResponse';
			input.value = JSON.stringify(response);
			form.appendChild(input);
			form.submit();
		} catch (error) {
			showPasskeyError(passkeyErrorMessage(error));
			button.disabled = false;
		}
	});
}

// eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
function setupPasskeyLogin() {
	if (!SimpleWebAuthnBrowser.browserSupportsWebAuthn()) return;
	document.querySelector('#passkey-login').classList.remove('is-hidden');
	setupPasskeyForm(document.querySelector('#passkey-login-form'), SimpleWebAuthnBrowser.startAuthentication);
}

// eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
function setupPasskeyRegistration() {
	const form = document.querySelector('#passkey-registration-form');
	if (!SimpleWebAuthnBrowser.browserSupportsWebAuthn()) {
		form.classList.add('is-hidden');
		showPasskeyError('This browser does not support passkeys.');
		return;
	}
	setupPasskeyForm(form, SimpleWebAuthnBrowser.startRegistration);
}
