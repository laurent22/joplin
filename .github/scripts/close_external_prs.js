// Closes pull requests unless one of these is true:
//
// - The author is the repo owner, an org member, a collaborator or a previous
//   contributor.
// - The author is in `allowedUsers`.
// - The PR only changes translation (.po) files.
// - The PR has the `approvedLabel` label.
//
// Runs on `opened` and `synchronize`, so a translation PR that later gains
// non-.po commits is closed too. When we close a PR we apply a marker label.
//
// A collaborator can approve a PR by adding `approvedLabel` (only users with
// triage access or above can add labels). On that `labeled` event, if we had
// closed the PR, it is reopened and the marker label removed.
//
// Invoked from .github/workflows/close-external-prs.yml via
// actions/github-script. Required input from `env`: PR_NUMBER, EVENT_ACTION.

module.exports = async ({ github, context, core }) => {
	const allowedUsers = ['renovate[bot]', 'joplinbot'];
	// CONTRIBUTOR = has at least one commit on the default branch, including translation-only ones.
	const allowedAssociations = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR'];
	const autoClosedLabel = 'auto-closed: external';
	const approvedLabel = 'approved';

	const prNumber = Number(process.env.PR_NUMBER);

	const { data: pr } = await github.rest.pulls.get({
		owner: context.repo.owner,
		repo: context.repo.repo,
		pull_number: prNumber,
	});
	const author = pr.user.login;
	const hasLabel = name => pr.labels.some(l => l.name === name);

	if (hasLabel(approvedLabel)) {
		if (process.env.EVENT_ACTION === 'labeled' && pr.state === 'closed' && hasLabel(autoClosedLabel)) {
			// Also closed for its title: check_pr_title.js reopens it once the title is fixed.
			if (hasLabel('auto-closed: invalid-title')) {
				await github.rest.issues.removeLabel({
					owner: context.repo.owner,
					repo: context.repo.repo,
					issue_number: prNumber,
					name: autoClosedLabel,
				});
				core.info('Approved, but the title is still invalid — leaving it closed.');
				return;
			}
			try {
				await github.rest.pulls.update({
					owner: context.repo.owner,
					repo: context.repo.repo,
					pull_number: prNumber,
					state: 'open',
				});
			} catch (error) {
				// Same as check_pr_title.js: GitHub refuses to reopen when another
				// open PR already exists from the same head→base branch pair.
				if (error.status === 422) {
					core.info('Cannot reopen — another PR is already open from the same branch.');
					return;
				}
				throw error;
			}
			await github.rest.issues.removeLabel({
				owner: context.repo.owner,
				repo: context.repo.repo,
				issue_number: prNumber,
				name: autoClosedLabel,
			});
			core.info('Approved by a collaborator — PR reopened.');
		} else {
			core.info('PR is approved — allowed.');
		}
		return;
	}

	if (process.env.EVENT_ACTION === 'labeled') return;

	if (allowedAssociations.includes(pr.author_association)) {
		core.info(`Author ${author} is ${pr.author_association} — allowed.`);
		return;
	}

	if (allowedUsers.includes(author)) {
		core.info(`Author ${author} is in the allow list — allowed.`);
		return;
	}

	const files = await github.paginate(github.rest.pulls.listFiles, {
		owner: context.repo.owner,
		repo: context.repo.repo,
		pull_number: prNumber,
		per_page: 100,
	});
	const isTranslationOnly = files.length > 0 && files.every(f => f.filename.endsWith('.po'));
	if (isTranslationOnly) {
		core.info('Translation-only PR — allowed.');
		return;
	}

	await github.rest.issues.createComment({
		owner: context.repo.owner,
		repo: context.repo.repo,
		issue_number: prNumber,
		body: [
			`@${author} thank you for your interest in contributing to Joplin!`,
			'',
			'At the moment we only accept pull requests from collaborators and previous contributors, apart from translation updates. This pull request has therefore been closed automatically.',
			'',
			'Please see [#16803](https://github.com/laurent22/joplin/issues/16803) for more information.',
		].join('\n'),
	});

	// Label first so check_pr_title.js sees it and doesn't reopen the PR.
	await github.rest.issues.addLabels({
		owner: context.repo.owner,
		repo: context.repo.repo,
		issue_number: prNumber,
		labels: [autoClosedLabel],
	});
	await github.rest.pulls.update({
		owner: context.repo.owner,
		repo: context.repo.repo,
		pull_number: prNumber,
		state: 'closed',
	});
	core.info(`Closed PR #${prNumber} from ${author}.`);
};
