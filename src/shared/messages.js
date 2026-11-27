/**
 * Message types for chrome.runtime messaging between background and content scripts.
 */

// Background ↔ Content
export const MSG = {
  // Settings
  GET_SETTINGS: 'getSettings',
  SET_SETTINGS: 'setSettings',

  // Playbook lifecycle
  RUN_PLAYBOOK: 'runPlaybook',
  STOP_PLAYBOOK: 'stopPlaybook',
  GET_STATUS: 'getPlaybookStatus',
  PLAYBOOK_STATUS: 'playbookStatus',
  RUN_COMPLETE: 'runComplete',
  GET_ACTIVE_RUNS: 'getActiveRuns',
  CAPTURE_TAB: 'captureTab',
  FOCUS_TAB: 'focusTab',             // a content script asks for its own tab to be brought to the front         // screenshot of the visible LinkedIn tab (fusenlink screenshot)   // runs in progress by tab (fusenlink upgrade's busy check)

  // Playbook/selector CRUD
  GET_PLAYBOOK: 'getPlaybook',
  GET_ALL_PLAYBOOKS: 'getAllPlaybooks',
  SAVE_PLAYBOOK: 'savePlaybook',
  DELETE_PLAYBOOK: 'deletePlaybook',
  GET_SELECTORS: 'getSelectors',
  SAVE_SELECTORS: 'saveSelectors',
  GET_FRAGMENTS: 'getFragments',
  SAVE_FRAGMENT: 'saveFragment',

  // Scheduling
  GET_SCHEDULES: 'getSchedules',
  SET_SCHEDULE: 'setSchedule',
  DELETE_SCHEDULE: 'deleteSchedule',

  // Updates
  CHECK_UPDATES: 'checkUpdates',

  // AI
  AI_REQUEST: 'aiRequest',
  AI_CONFIGURE: 'aiConfigure',
  AI_STATUS: 'aiStatus',
  AI_INTERACTIVE_STEP: 'aiInteractiveStep',

  // Data store
  STORE_DATA: 'storeData',
  GET_DATA: 'getData',
  DELETE_DATA: 'deleteData',
  EXPORT_DATA: 'exportData',
  LOG_ACTIVITY: 'logActivity',
  RUN_TRACE: 'runTrace',
  REPORT_ERROR: 'reportError',      // an extension page or content script hit an error (ER-01)
  GET_DAILY_LIMITS: 'getDailyLimits',
  CLAIM_DAILY_RUN: 'claimDailyRun',
  GET_DAILY_RUNS: 'getDailyRuns',
  SET_DAILY_LIMITS: 'setDailyLimits',
  GET_REPLY_STATS: 'getReplyStats',
  GET_REPLY_PROFILE: 'getReplyProfile',
  IMPORT_CONNECTIONS: 'importConnections',
  SET_REPLY_PROFILE: 'setReplyProfile',
  GET_REPLY_QUEUE: 'getReplyQueue',        // the Review Queue's items (queue page, fusenlink queue)
  REPLY_QUEUE_ACTION: 'replyQueueAction',  // send / archive / skip / undo one item (queue page)
  OPEN_REPLY_QUEUE: 'openReplyQueue',      // open the queue page in a tab  // what the user did with reply-unread's options (fusenlink replies)

  // Sequences
  CREATE_SEQUENCE: 'createSequence',
  GET_SEQUENCES: 'getSequences',
  GET_SEQUENCE: 'getSequence',
  DELETE_SEQUENCE: 'deleteSequence',
  ENROLL_CONTACTS: 'enrollContacts',
  MARK_REPLIED: 'markReplied',
  PROCESS_SEQUENCES: 'processSequences',
  RECORD_MESSAGE_SENT: 'recordMessageSent',
  SET_SEQUENCE_STATUS: 'setSequenceStatus',
  CHECK_REPLIES: 'checkReplies',
  RESTAGGER_SEQUENCE: 'restaggerSequence',

  // Cohort
  GET_COHORT: 'getCohort',
  SAVE_COHORT: 'saveCohort',
  SYNC_COHORT: 'syncCohort',
  GET_LEADERBOARD: 'getLeaderboard',
  GET_CONTENT_CALENDAR: 'getContentCalendar',
  GET_SHARED_TEMPLATES: 'getSharedTemplates',
  DETECT_WARM_INTROS: 'detectWarmIntros',
  UPLOAD_MY_CONNECTIONS: 'uploadMyConnections',

  // WebSocket bridge
  WS_STATUS: 'wsStatus',
  WS_COMMAND: 'wsCommand',
  WS_RESPONSE: 'wsResponse',

  // LinkedIn session (li_at) capture for headless/unattended runs
  CAPTURE_SESSION: 'captureSession',
  GET_SESSION: 'getSession',
  CLEAR_SESSION: 'clearSession',
  SET_SESSION_STATUS: 'setSessionStatus'
};

// Playbook execution states
export const PLAYBOOK_STATE = {
  IDLE: 'idle',
  RUNNING: 'running',
  STOPPED: 'stopped',
  COMPLETE: 'complete',
  ERROR: 'error'
};

// Trust levels for playbooks
export const TRUST_LEVEL = {
  AUTO: 'auto',         // Runs without user interaction
  REVIEW: 'review',     // AI proposes, user approves destructive actions
  INTERACTIVE: 'interactive' // Full agent loop with user oversight
};

// Actions that are considered "write" (destructive) for trust checks.
// dismissModal is excluded — it's cleanup, not destructive.
export const WRITE_ACTIONS = [
  'click', 'typeText', 'handleInviteModal', 'navigateNext',
  'navigate',        // leaves the page / opens a tab
  'verifyDropdown'   // clicks the "More" button to open a menu
];
