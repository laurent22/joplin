import { VersionInfo } from '@joplin/lib/services/plugins/api/types';
import Setting from '@joplin/lib/models/Setting';
import { reg } from '@joplin/lib/registry';
import BasePlatformImplementation, { Joplin } from '@joplin/lib/services/plugins/BasePlatformImplementation';
import { CreateFromPdfOptions, Implementation as ImagingImplementation } from '@joplin/lib/services/plugins/api/JoplinImaging';
import { _ } from '@joplin/lib/locale';
import shim, { ClipboardApi } from '@joplin/lib/shim';
import Clipboard from '@react-native-clipboard/clipboard';



interface Components {
	[key: string]: unknown;
}

// PlatformImplementation provides access to platform specific dependencies,
// such as the clipboard, message dialog, etc. It allows having the same plugin
// API for all platforms, but with different implementations.
export default class PlatformImplementation extends BasePlatformImplementation {

	private static instance_: PlatformImplementation;
	private joplin_: Joplin;
	private components_: Components;

	public static instance(): PlatformImplementation {
		if (!this.instance_) this.instance_ = new PlatformImplementation();
		return this.instance_;
	}

	public get versionInfo(): VersionInfo {
		return {
			version: shim.appVersion(),
			syncVersion: Setting.value('syncVersion'),
			profileVersion: reg.db().version(),
			platform: 'mobile',
		};
	}

	public constructor() {
		super();

		this.components_ = {};

		this.joplin_ = {
			views: {
				dialogs: {
					showMessageBox: async (message: string) => {
						return await shim.showMessageBox(
							message,
							{ title: _('Plugin message') },
						);
					},
					showOpenDialog: async (_options) => {
						throw new Error('Not implemented: showOpenDialog');
					},
				},
			},
		};
	}

	public registerComponent(name: string, component: unknown) {
		this.components_[name] = component;
	}

	public unregisterComponent(name: string) {
		delete this.components_[name];
	}

	public get joplin(): Joplin {
		return this.joplin_;
	}

	public get imaging(): ImagingImplementation {
		return {
			createFromPath: async (_path: string) => {
				throw new Error('Not implemented: createFromPath');
			},
			createFromPdf: (_path: string, _options: CreateFromPdfOptions) => {
				throw new Error('Not implemented: createFromPdf');
			},
			getPdfInfo: async () => {
				throw new Error('Not implemented: getPdfInfo');
			},
		};
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Matches BasePlatformImplementation.nativeImage's `any` return; tightening here would require updating the base class first
	public get nativeImage(): any {
		return null;
	}

	public get clipboard() {
		const baseApi = {
			readHTML: () => { throw new Error('Not available on mobile'); },
			writeImage: () => { throw new Error('Not available on mobile'); },
		};

		// Deny access to the clipboard on iOS, as per AppStore guidelines
		// (as of March 2024).
		if (shim.mobilePlatform() === 'ios') {
			const onUnavailable = () => {
				throw new Error('Not available on iOS');
			};
			return {
				...baseApi,
				readText: onUnavailable,
				writeText: onUnavailable,
				read: onUnavailable,
				write: onUnavailable,
				availableFormats: async () => [],
			} satisfies ClipboardApi;
		}

		return {
			...baseApi,
			readText: async () => Clipboard.getString(),
			writeText: async (text: string) => Clipboard.setString(text),
			read: async () => {
				return {
					text: await Clipboard.getString(),
					image: undefined,
					formats: ['text/plain'],
				};
			},
			write: async ({ text }) => {
				if (text === undefined) throw new Error('Only text can be written on mobile');
				return Clipboard.setString(text);
			},
			availableFormats: async () => ['text/plain'],
		} satisfies ClipboardApi;
	}
}
