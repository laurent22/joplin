import inlineRenderingExtensions from './inlineRenderingExtensions';
import replaceBulletLists from './replaceBulletLists';
import replaceCheckboxes from './replaceCheckboxes';
import replaceDividers from './replaceDividers';

export default () => {
	return [
		replaceCheckboxes,
		replaceBulletLists,
		inlineRenderingExtensions,
		replaceDividers,
	];
};
