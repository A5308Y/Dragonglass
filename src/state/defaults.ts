import { parseMiteSettings } from "../domain/mite";
import { DEFAULT_TRANSCRIPTION } from "../domain/transcription";
import { DEFAULT_GITHUB } from "../domain/github";
import { DEFAULT_HANDOFF } from "../domain/handoff";
import { DEFAULT_STEAM } from "../domain/steam";
import { DEFAULT_LINEAR } from "../domain/linear";
import { DEFAULT_CHAT } from "../domain/chat";
import { DEFAULT_NEXT_MOVE } from "../domain/next-move";
import { DEFAULT_USAGE_LOG } from "../domain/usage-log";
import { ATTACHMENT_LIMIT_MB } from "../domain/mail-attachments";
import { localDate } from "../utils/date";
import { DEFAULT_FEED_CHECK_TIMES } from "../domain/attention";
import { DEFAULT_PROJECT_BOARD_COLUMNS } from "../domain/types";
import type { GtdSettings, SavedView } from "../domain/types";

const DEFAULT_SORT = { field: "created", direction: "desc" } as const;

export function createDefaultViews(): SavedView[] {
  return [
    {
      id: "default-next",
      name: "Next Actions",
      filters: [
        { kind: "value", field: "status", operator: "in", values: ["next"] },
      ],
      groupBy: "status",
      sort: { field: "due", direction: "asc" },
      visibleColumns: ["next"],
    },
    {
      id: "default-waiting",
      name: "Waiting For",
      filters: [{ kind: "value", field: "status", operator: "in", values: ["waiting"] }],
      groupBy: "status",
      sort: DEFAULT_SORT,
      visibleColumns: ["waiting"],
    },
    {
      id: "default-due-soon",
      name: "Due Soon",
      filters: [
        { kind: "value", field: "status", operator: "notIn", values: ["done", "cancelled"] },
        { kind: "due", operator: "withinNextDays", value: 7 },
      ],
      groupBy: "status",
      sort: { field: "due", direction: "asc" },
      visibleColumns: null,
    },
    {
      id: "default-all-open",
      name: "All Open",
      filters: [{ kind: "value", field: "status", operator: "notIn", values: ["done", "cancelled"] }],
      groupBy: "status",
      sort: DEFAULT_SORT,
      visibleColumns: ["next", "waiting", "scheduled"],
    },
  ];
}

export function defaultSettings(): GtdSettings {
  return {
    inboxDirectory: "GTD/Inbox",
    referenceDirectory: "General Reference",
    projectsDirectory: "GTD/Projects",
    actionsDirectory: "GTD/Actions",
    defaultProjectImage: "",
    projectImageStyle: "",
    showProjectBoardImages: true,
    projectBoardColumnsBy: "status",
    projectBoardSections: "none",
    defaultActionStatus: "next",
    showDoneColumn: true,
    doneSound: false,
    projectBoardColumns: [...DEFAULT_PROJECT_BOARD_COLUMNS],
    savedViews: createDefaultViews(),
    activeSavedViewId: null,
    lastWeeklyReview: "",
    lastOverview: "",
    logTimings: false,
    usageLog: { ...DEFAULT_USAGE_LOG },
    googleCalendar: {
      enabled: false,
      endpointUrl: "",
      sharedSecret: "",
      sourceId: "",
      defaultDurationMinutes: 30,
    },
    sitting: {
      storePath: "GTD/sittings.json",
      focusMinutes: 25,
      logToDiary: false,
      sound: "off",
      soundFolder: "Dragonglass/Focus Sounds",
      soundVolume: 30,
      mite: parseMiteSettings({}, localDate()),
    },
    brainstorm: {
      imagesDirectory: "Dragonglass/Brainstorm Inspiration",
    },
    transcription: { ...DEFAULT_TRANSCRIPTION },
    chat: { ...DEFAULT_CHAT },
    nextMove: { ...DEFAULT_NEXT_MOVE },
    processingPartner: {
      provider: "local",
      openaiModel: "",
      openaiKeySecret: "",
    },
    checklists: {
      directory: "GTD/Checklists",
      storePath: "GTD/checklists.json",
      daily: "",
      focusReset: "GTD/Checklists/Focus Reset.md",
    },
    agent: {
      runsDirectory: "",
      kitDirectory: "",
      dockerPath: "",
      keychainService: "dragonglass-agent",
      defaultBudgetUsd: 5,
      model: "claude-opus-5-5",
      maxTurns: 80,
      reportToInbox: true,
      localModel: "",
      localModelUrl: "http://host.docker.internal:1234",
      localKeychainService: "",
      localMaxMinutes: 120,
      localMaxTurns: 300,
      codexHomeDirectory: "",
      codexModel: "",
      codexMaxMinutes: 60,
      localContextTokens: 32768,
      localMaxReplyTokens: 8192,
      lamdera: {
        kitDirectory: "",
        envFile: "docker/.env",
        repositoriesFile: "docker/repositories.yml",
        repositories: {},
        reviewContext: "Laptop",
      },
    },
    feeds: {
      enabled: false,
      storePath: "GTD/feeds.json",
      refreshMinutes: 30,
      readingContext: "Read/Review",
      checkTimes: [...DEFAULT_FEED_CHECK_TIMES],
      lastViewed: "",
    },
    linear: { ...DEFAULT_LINEAR },
    github: { ...DEFAULT_GITHUB },
    handoff: { ...DEFAULT_HANDOFF },
    steam: { ...DEFAULT_STEAM, leftOut: [] },
    mail: {
      enabled: false,
      storePath: "GTD/mail.json",
      refreshMinutes: 30,
      importCap: 50,
      reviewContext: "Laptop",
      importAttachments: true,
      attachmentLimitMb: ATTACHMENT_LIMIT_MB.default,
      accounts: [],
      passwords: {},
    },
    schemaVersion: 11,
  };
}
