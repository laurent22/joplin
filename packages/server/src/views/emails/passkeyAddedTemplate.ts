import markdownUtils from '@joplin/lib/markdownUtils';
import config from '../../config';
import { EmailSubjectBody } from '../../models/EmailModel';

interface TemplateView {
	changePasswordUrl: string;
	addedTime: string;
}

export default (view: TemplateView): EmailSubjectBody => {
	return {
		subject: `[${config().appName}] A passkey was added to your account`,
		body: `

A passkey was added to your ${config().appName} account on ${view.addedTime}. It can be used to log in without your password.

If this was you, no further action is needed.

If this wasn't you, someone might be using your account. Please [change your password](${markdownUtils.escapeLinkUrl(view.changePasswordUrl)}), which also removes all your passkeys.
`.trim(),
	};
};
