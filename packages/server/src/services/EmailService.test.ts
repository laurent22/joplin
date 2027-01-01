import { createTransport } from 'nodemailer';
import config from '../config';
import { afterAllTests, beforeAllDb, beforeEachDb, models } from '../utils/testing/testUtils';
import { Env } from '../utils/types';
import EmailService from './EmailService';

jest.mock('nodemailer', () => ({
	...jest.requireActual('nodemailer'),
	createTransport: jest.fn(),
}));

// Goes through Nodemailer's actual address parsing, but without sending anything
const mockTransport = () => {
	const transport = jest.requireActual('nodemailer').createTransport({ streamTransport: true, buffer: true });
	jest.mocked(createTransport).mockReturnValue(transport);
	return jest.spyOn(transport, 'sendMail');
};

describe('EmailService', () => {

	beforeAll(async () => {
		await beforeAllDb('EmailService');
		config().mailer.noReplyName = 'Joplin';
		config().mailer.noReplyEmail = 'noreply@example.com';
	});

	afterAll(async () => {
		await afterAllTests();
	});

	beforeEach(async () => {
		await beforeEachDb();
	});

	test.each([
		'',
		'Jo Smith',
		'Smith, Jo',
		'other@example.org \\',
		'other@example.org, \\',
		'other@example.org (\\',
		'" <other@example.org>, "',
		'Jo\r\nBcc: other@example.org',
	])('should only send to the recipient address when the name is %j', async (recipientName) => {
		const sendMail = mockTransport();

		await models().email().push({
			recipient_email: 'user@example.com',
			recipient_name: recipientName,
			subject: 'Test',
			body: 'Test',
		});

		await new EmailService(Env.Dev, models(), config()).runMaintenance();

		const [email] = await models().email().all();
		expect(email.error).toBe('');
		expect(email.sent_success).toBe(1);

		expect(sendMail).toHaveBeenCalledTimes(1);
		const info = await sendMail.mock.results[0].value;
		expect(info.envelope).toEqual({ from: 'noreply@example.com', to: ['user@example.com'] });
		expect(info.message.toString()).not.toMatch(/^Bcc:/m);
	});

});
