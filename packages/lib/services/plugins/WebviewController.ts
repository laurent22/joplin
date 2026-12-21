import ViewController, { EmitMessageEvent, PluginStore } from './ViewController';
import { MessageListenerCallback } from './Plugin';
import shim from '../../shim';
import { ButtonSpec, DialogResult, ViewHandle } from './api/types';
import { toSystemSlashes } from '../../path-utils';
import PostMessageService, { MessageParticipant } from '../PostMessageService';
import { PluginEditorViewState, PluginViewState } from './reducer';
import { defaultWindowId } from '../../reducer';
import Logger from '@joplin/utils/Logger';

const logger = Logger.create('WebviewController');

export enum ContainerType {
	Panel = 'panel',
	Dialog = 'dialog',
	Editor = 'editor',
}

export interface Options {
	containerType: ContainerType;
}

interface CloseResponse {
	resolve: (value: DialogResult | PromiseLike<DialogResult>)=> void;
	reject: (reason?: unknown)=> void;
}

interface LayoutItem {
	key?: string;
	children?: LayoutItem[];
	visible?: boolean;
}

// TODO: Copied from:
// packages/app-desktop/gui/ResizableLayout/utils/findItemByKey.ts
function findItemByKey(layout: LayoutItem, key: string): LayoutItem | null {
	if (!layout) throw new Error('Layout cannot be null');

	function recurseFind(item: LayoutItem): LayoutItem | null {
		if (item.key === key) return item;

		if (item.children) {
			for (const child of item.children) {
				const found = recurseFind(child);
				if (found) return found;
			}
		}
		return null;
	}

	return recurseFind(layout);
}

interface EditorUpdateEvent {
	noteId: string;
	newBody: string;
}
type EditorUpdateListener = (event: EditorUpdateEvent)=> void;

interface EditorInsertTextEvent {
	text: string;
}
type EditorInsertTextListener = (event: EditorInsertTextEvent)=> void|Promise<void>;

interface SaveNoteEvent {
	noteId: string;
	body: string;
}
type OnSaveNoteCallback = (saveNoteEvent: SaveNoteEvent)=> void;

export default class WebviewController extends ViewController {

	private baseDir_: string;
	private messageListener_: MessageListenerCallback = null;
	private updateListener_: EditorUpdateListener|null = null;
	private insertTextListener_: EditorInsertTextListener|null = null;
	private closeResponse_: CloseResponse = null;
	private containerType_: ContainerType = null;
	private saveNoteListener_: OnSaveNoteCallback|null = null;

	public constructor(handle: ViewHandle, pluginId: string, store: PluginStore, baseDir: string, containerType: ContainerType, parentWindowId: string|null) {
		super(handle, pluginId, store);
		this.baseDir_ = toSystemSlashes(baseDir, 'linux');
		this.containerType_ = containerType;

		const view: PluginViewState = {
			id: this.handle,
			editorTypeId: '',
			type: this.type,
			containerType: containerType,
			html: '',
			scripts: [],
			buttons: null,
			fitToContent: true,
			// Opened is used for dialogs and mobile panels (which are shown
			// like dialogs):
			opened: containerType === ContainerType.Panel,
			active: false,
			parentWindowId,
		};

		this.store.dispatch({
			type: 'PLUGIN_VIEW_ADD',
			pluginId: pluginId,
			view,
		});
	}

	public destroy() {
		this.store.dispatch({
			type: 'PLUGIN_VIEW_REMOVE',
			pluginId: this.pluginId,
			viewId: this.storeView.id,
		});
	}

	public get type(): string {
		return 'webview';
	}

	// Returns `null` if the view can be shown in any window.
	public get parentWindowId(): string {
		return this.storeView.parentWindowId;
	}

	private setStoreProp(name: string, value: unknown) {
		this.store.dispatch({
			type: 'PLUGIN_VIEW_PROP_SET',
			pluginId: this.pluginId,
			id: this.handle,
			name: name,
			value: value,
		});
	}

	public get html(): string {
		return this.storeView.html;
	}

	public set html(html: string) {
		this.setStoreProp('html', html);
	}

	public get containerType(): ContainerType {
		return this.storeView.containerType;
	}

	public async addScript(path: string) {
		const fullPath = toSystemSlashes(shim.fsDriver().resolve(`${this.baseDir_}/${path}`), 'linux');

		if (fullPath.indexOf(this.baseDir_) !== 0) throw new Error(`Script appears to be outside of plugin base directory: ${fullPath} (Base dir: ${this.baseDir_})`);

		this.store.dispatch({
			type: 'PLUGIN_VIEW_PROP_PUSH',
			pluginId: this.pluginId,
			id: this.handle,
			name: 'scripts',
			value: fullPath,
		});
	}

	public postMessage(message: unknown) {
		const messageId = `plugin_${Date.now()}${Math.random()}`;

		void PostMessageService.instance().postMessage({
			pluginId: this.pluginId,
			viewId: this.handle,
			windowId: defaultWindowId,
			contentScriptId: null,
			from: MessageParticipant.Plugin,
			to: MessageParticipant.UserWebview,
			id: messageId,
			content: message,
		});

	}

	public async emitMessage(event: EmitMessageEvent) {
		if (!this.messageListener_) return undefined;

		return this.messageListener_(event.message);
	}

	// Returns whether the update reached the plugin listener.
	public emitUpdate(event: EditorUpdateEvent): boolean {
		if (!this.updateListener_) return false;

		if (this.containerType_ === ContainerType.Editor && (!this.active || !this.visible)) {
			logger.info('emitMessage: Not emitting update because editor is disabled or hidden:', this.pluginId, this.handle, this.active, this.visible);
			return false;
		}

		this.updateListener_(event);
		return true;
	}

	// Returns `false` if the text could not be inserted, because the editor does not support it, or
	// because it is hidden or disabled
	public emitInsertText(event: EditorInsertTextEvent) {
		if (!this.insertTextListener_) return false;
		if (!this.active || !this.visible) return false;

		// The listener is a plugin callback, which may fail. Its errors are logged, without waiting
		// for the text to be inserted.
		const insertText = async () => {
			try {
				await this.insertTextListener_(event);
			} catch (error) {
				logger.error('emitInsertText: Error in plugin callback:', this.pluginId, this.handle, error);
			}
		};
		void insertText();

		return true;
	}

	public onMessage(callback: MessageListenerCallback) {
		this.messageListener_ = callback;
	}

	public onUpdate(callback: EditorUpdateListener) {
		this.updateListener_ = callback;
	}

	public onInsertText(callback: EditorInsertTextListener) {
		this.insertTextListener_ = callback;
	}

	public get visible(): boolean {
		const appState = this.store.getState();

		if (this.containerType_ === ContainerType.Panel) {
			// Mobile: There is no appState.mainLayout
			if (!this.showWithAppLayout()) {
				return this.storeView.opened;
			}

			const mainLayout = appState.mainLayout;
			const item = findItemByKey(mainLayout, this.handle);
			return item ? item.visible : false;
		} else if (this.containerType_ === ContainerType.Editor) {
			const state = this.storeView as PluginEditorViewState;
			return state.active && state.opened;
		} else if (this.containerType_ === ContainerType.Dialog) {
			return this.storeView.opened;
		}

		const exhaustivenessCheck: never = this.containerType_;
		throw new Error(`Unknown container type: ${exhaustivenessCheck}`);
	}

	public setOpen(show = true): null|Promise<DialogResult|null> {
		this.setStoreProp('opened', show);

		if (this.containerType_ === ContainerType.Panel) {
			if (this.showWithAppLayout()) {
				this.store.dispatch({
					type: 'MAIN_LAYOUT_SET_ITEM_PROP',
					itemKey: this.handle,
					propName: 'visible',
					propValue: show,
				});
			}
			return null;
		} else if (this.containerType_ === ContainerType.Dialog) {
			if (this.closeResponse_) {
				this.closeResponse_.resolve(null);
				this.closeResponse_ = null;
			}

			if (show) {
				this.store.dispatch({
					type: 'VISIBLE_DIALOGS_ADD',
					name: this.handle,
				});

				return new Promise<DialogResult>((resolve, reject) => {
					this.closeResponse_ = { resolve, reject };
				});
			} else {
				this.store.dispatch({
					type: 'VISIBLE_DIALOGS_REMOVE',
					name: this.handle,
				});

				return null;
			}
		} else if (this.containerType_ === ContainerType.Editor) {
			return null;
		}

		const exhaustivenessCheck: never = this.containerType_;
		throw new Error(`Unknown container type: ${exhaustivenessCheck}`);
	}

	public async hide(): Promise<void> {
		await this.setOpen(false);
	}

	// ---------------------------------------------
	// Specific to panels
	// ---------------------------------------------

	private showWithAppLayout() {
		return this.containerType === ContainerType.Panel && !!this.store.getState().mainLayout;
	}


	// ---------------------------------------------
	// Specific to dialogs
	// ---------------------------------------------

	public close() {
		void this.setOpen(false);
	}

	public closeWithResponse(result: DialogResult) {
		const responseCallback = this.closeResponse_;
		// Clear the closeResponse_ to prevent the default behavior
		// (which sends a response of null).
		this.closeResponse_ = null;

		this.close();

		responseCallback?.resolve(result);
	}

	public get buttons(): ButtonSpec[] {
		return this.storeView.buttons;
	}

	public set buttons(buttons: ButtonSpec[]) {
		this.setStoreProp('buttons', buttons);
	}

	public get fitToContent(): boolean {
		return this.storeView.fitToContent;
	}

	public set fitToContent(fitToContent: boolean) {
		this.setStoreProp('fitToContent', fitToContent);
	}

	// ---------------------------------------------
	// Specific to editors
	// ---------------------------------------------

	public setEditorTypeId(id: string) {
		this.setStoreProp('editorTypeId', id);
	}

	public setActive(active: boolean) {
		this.setStoreProp('active', active);
	}

	public get active(): boolean {
		// For compatibility with older versions of Joplin
		if (this.containerType_ !== ContainerType.Editor) {
			return this.visible;
		}

		const state = this.storeView as PluginEditorViewState;
		return state.active;
	}

	public async requestSaveNote(event: SaveNoteEvent) {
		if (!this.saveNoteListener_) {
			logger.warn('Note save requested, but no save handler was registered. View ID: ', this.storeView?.id);
			return;
		}
		this.saveNoteListener_(event);
	}

	public onNoteSaveRequested(listener: OnSaveNoteCallback) {
		this.saveNoteListener_ = listener;
	}
}
