import { ElectronApplication } from '@playwright/test';
import { expect } from './test';
import type { Menu } from 'electron';

type GlobalWithMenu = typeof globalThis & { lastPopupMenu?: Menu|null };

// Native context menus can't be controlled from Playwright.
const mockContextMenu = async (electronApp: ElectronApplication) => {
	await electronApp.evaluate(({ Menu }) => {
		Menu.prototype.popup = function(this: Menu) {
			(globalThis as GlobalWithMenu).lastPopupMenu = this;
		};
	});

	return {
		clickItem: async (query: { id: string } | { label: string }) => {
			await expect.poll(() => electronApp.evaluate((_electron, query) => {
				const global = globalThis as GlobalWithMenu;
				const menu = global.lastPopupMenu;
				const items = menu?.items;
				const item = 'label' in query ? items?.find(item => item.label === query.label) : menu?.getMenuItemById(query.id);
				if (!item) return false;

				global.lastPopupMenu = null;
				item.click();
				return true;
			}, query)).toBe(true);
		},
		// Waits for a menu to be shown, then returns the labels of its items
		nextMenuLabels: async () => {
			let labels: string[]|null = null;
			await expect.poll(async () => {
				labels = await electronApp.evaluate(() => {
					const global = globalThis as GlobalWithMenu;
					const menu = global.lastPopupMenu;
					global.lastPopupMenu = null;
					return menu?.items.map(item => item.label) ?? null;
				});
				return labels;
			}).not.toBeNull();
			return labels;
		},
	};
};

export default mockContextMenu;
