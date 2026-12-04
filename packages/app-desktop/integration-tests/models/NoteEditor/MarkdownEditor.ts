import { Locator } from '@playwright/test';
import BaseEditor from './BaseEditor';

export default class MarkdownEditor implements BaseEditor {
	public readonly container: Locator;
	public readonly content: Locator;
	private readonly input: Locator;
	public constructor(parent: Locator) {
		this.container = parent.locator('.CodeMirror');
		this.content = this.container.locator('.cm-content, .CodeMirror-code');
		this.input = this.container.locator('.cm-content, .CodeMirror-code[contenteditable="true"], textarea');
	}

	public async waitFor() {
		await this.container.waitFor();
	}

	public async pressKey(text: string) {
		await this.input.press(text);
	}

	public async typeText(text: string) {
		await this.focusContent();
		await this.input.pressSequentially(text);
	}

	public async focusContent() {
		// eslint-disable-next-line no-restricted-properties -- The focusHandler wrapper can't be used here, since Playwright's focus needs to be awaited
		await this.input.focus();
	}

	public async innerText() {
		return this.content.innerText();
	}
}
