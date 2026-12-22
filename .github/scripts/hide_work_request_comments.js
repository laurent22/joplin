// Hides comment spam in which someone without a previous commit asks to
// work on the issue ("can I work on this?", "please assign me", "I'd like to
// take this one"...). Only collaborators and previous contributors can open
// pull requests (#16803), so these comments are noise, and it's about 10%
// of all comments.
//
// The workflow skips contributors and the issue's reporter, whose comments
// often carry real context. Comments are hidden as off-topic rather than deleted
// so that a false positive can be unhidden with one click.
//
// Invoked from .github/workflows/hide-work-request-comments.yml via
// actions/github-script.

const target = '(this|it|that|the issue|this issue|this one|this task|this bug|this feature)';
const verb = '(work on|look into|investigate|contribute|fix|tackle|address|resolve|handle|pick (this|it) up|pick up|take (this|it) on|take (this|that) one|take this (issue|task|bug))';
const verbIng = '(working on|looking into|investigating|contributing|fixing|tackling|addressing|resolving|handling|picking up|taking on)';

const patterns = [
	new RegExp(`\\b(can|could|may) i (please )?(start |begin )?(work(ing)? on|pick( up)?|tackle|handle|contribute to) ${target}\\b`),
	/\bassign(ing|ed)? (it |this |this issue |this task |the issue )?(to )?me\b/,
	/^\s*\/assign/m,
	/\b(i('d| would| had)? (really )?(like|love|want|wish|hope|ask|request)|(can|could|may) i|(i'?m|i am) (happy|glad|willing|ready|eager)) (to )?(please )?be assigned\b/,
	new RegExp(`\\b(i|and|but)('d| would| had) (really )?(like|love|be happy|be glad|want) to (help )?((start|begin) ${verbIng}|${verb})`),
	new RegExp(`\\b(i'?m|i am|and|i'd be|i would be) (very |really |also )?(interested|keen) (in|on) ${verbIng}`),
	new RegExp(`\\b(i'?m|i am) (happy|glad|willing|ready|eager) to ${verb}`),
	new RegExp(`\\bi (want|wanna|can|will|'ll) (to |try to )?(work on|tackle|pick up|take (this|it) on|take this (one|issue|task))`),
	/\bi (can|could|will|'ll) take (this|it)( on| up| forward| over)?(?=[.!,\n]|$)/,
	new RegExp(`\\b(i'?m|i am) (currently |now |already )?(going to |planning to )?(work(ing)? on) ${target}\\b`),
	/\b(i'?m|i am|and) (currently )?working on a fix\b/,
	/\b(i'll|i will|will) (shortly |soon )?(open|submit|raise|create|send) (a |the )?(pr|pull request)\b/,
	/^\s*(@\S+\s+)*working on (this|it)\b/m,
	/\bwould you be open to (a contribution|me taking|me working)/,
	/\b(okay|ok|fine|alright|comfortable) with me (proceeding|working|taking|picking|starting|tackling|fixing|handling)\b/,
	/\b(my first contribution|first[- ]time contributor|as an open[- ]source contribution|new to open[- ]source|contributions are welcome|up for grabs)\b/,
	/\b(get started|start|begin) (with )?contributing\b/,
];

// Translation offers are welcome via issues (#16803).
const exemptPattern = /\b(translate|translating|translation|translations|translator|localisation|localization|\.po\b)/;

const isWorkRequest = body => {
	const text = body
		.toLowerCase()
		.replace(/[‘’]/g, '\'')
		.split('\n')
		.filter(line => !line.trim().startsWith('>'))
		.join('\n');
	if (exemptPattern.test(text)) return false;
	return patterns.some(p => p.test(text));
};

module.exports = async ({ github, context, core }) => {
	const comment = context.payload.comment;
	if (!isWorkRequest(comment.body)) {
		core.info('Not a work request — leaving it.');
		return;
	}

	core.info(`Hiding comment by ${comment.user.login}: ${comment.html_url}`);
	await github.graphql(`
		mutation($id: ID!) {
			minimizeComment(input: { subjectId: $id, classifier: OFF_TOPIC }) {
				minimizedComment { isMinimized }
			}
		}
	`, { id: comment.node_id });
};

module.exports.isWorkRequest = isWorkRequest;
