import { Routers } from '../utils/routeUtils';

import apiBatch from './api/batch';
import apiBatchItems from './api/batch_items';
import apiDebug from './api/debug';
import apiEvents from './api/events';
import apiItems from './api/items';
import apiLocks from './api/locks';
import apiPing from './api/ping';
import apiSessions from './api/sessions';
import apiShares from './api/shares';
import apiShareUsers from './api/share_users';
import apiUsers from './api/users';
import apiApplicationAuth from './api/application_auth';
import apiLogin from './api/login';
import apiTranscribe from './api/transcribe';

import adminDashboard from './admin/dashboard';
import adminEmails from './admin/emails';
import adminTasks from './admin/tasks';
import adminUserDeletions from './admin/user_deletions';
import adminUsers from './admin/users';
import adminReports from './admin/reports';

import indexChanges from './index/changes';
import indexHelp from './index/help';
import indexHome from './index/home';
import indexItems from './index/items';
import indexLogin from './index/login';
import indexLogout from './index/logout';
import indexNotifications from './index/notifications';
import indexPassword from './index/password';
import indexPrivacy from './index/privacy';
import indexShares from './index/shares';
import indexSignup from './index/signup';
import indexStripe from './index/stripe';
import indexTerms from './index/terms';
import indexUpgrade from './index/upgrade';
import indexUsers from './index/users';
import indexMFA from './index/mfa';
import indexApplications from './index/applications';
import indexRecoveryCodes from './index/recovery_codes';
import indexPasskeys from './index/passkeys';

import defaultRoute from './default';

const routes: Routers = {
	'api/batch_items': apiBatchItems,
	'api/batch': apiBatch,
	'api/debug': apiDebug,
	'api/events': apiEvents,
	'api/items': apiItems,
	'api/locks': apiLocks,
	'api/ping': apiPing,
	'api/saml': apiLogin,
	'api/login_with_code': apiLogin,
	'api/web_login_base_url': apiLogin,
	'api/sessions': apiSessions,
	'api/share_users': apiShareUsers,
	'api/shares': apiShares,
	'api/users': apiUsers,
	'api/application_auth': apiApplicationAuth,
	'api/transcribe': apiTranscribe,

	'admin/dashboard': adminDashboard,
	'admin/emails': adminEmails,
	'admin/tasks': adminTasks,
	'admin/user_deletions': adminUserDeletions,
	'admin/users': adminUsers,
	'admin/reports': adminReports,

	'changes': indexChanges,
	'help': indexHelp,
	'home': indexHome,
	'items': indexItems,
	'login/passkey_options': indexLogin,
	'login/passkey': indexLogin,
	'login': indexLogin,
	'logout': indexLogout,
	'notifications': indexNotifications,
	'password': indexPassword,
	'privacy': indexPrivacy,
	'shares': indexShares,
	'signup': indexSignup,
	'stripe': indexStripe,
	'terms': indexTerms,
	'upgrade': indexUpgrade,
	'users': indexUsers,
	'mfa': indexMFA,
	'applications': indexApplications,
	'recovery_codes/auth': indexRecoveryCodes,
	'recovery_codes': indexRecoveryCodes,
	'passkeys/registration_options': indexPasskeys,
	'passkeys/rename': indexPasskeys,
	'passkeys/delete': indexPasskeys,
	'passkeys': indexPasskeys,

	'': defaultRoute,
};

export default routes;
