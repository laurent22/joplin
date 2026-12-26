import indentWrappedListItems from './indentWrappedListItems';
import inlineRenderingExtensions from './inlineRenderingExtensions';
import replaceBulletLists from './replaceBulletLists';
import replaceCheckboxes from './replaceCheckboxes';
import replaceDividers from './replaceDividers';

export default () => {
	return [
		indentWrappedListItems,
		replaceCheckboxes,
		replaceBulletLists,
		inlineRenderingExtensions,
		replaceDividers,
	];
};
