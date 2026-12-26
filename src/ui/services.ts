import type { App, TFile } from "obsidian";
import type { ActionInput, ActionStatus, GtdSettings, ProjectStatus } from "../domain/types";
import type { AgentService } from "../agent/agent-service";
import type { HandoffService } from "../handoff/handoff-service";
import type { LinearService } from "../linear/linear-service";
import type { SteamService } from "../steam/steam-service";
import type { TextReader } from "../inbox/text-reader";
import type { Transcriber } from "../inbox/transcriber";
import type { GtdRepository } from "../repository/gtd-repository";
import type { SavedViewService } from "../state/saved-view-service";
import type { DragonglassThemes } from "./themes";

/** Details a new Action can come with, to be changed in the form. */
export type NewActionDetails = Pick<ActionInput, "energy" | "estimate">;

export interface GtdServices {
  themes?: DragonglassThemes;
  app: App;
  repository: GtdRepository;
  /** Runs delegated Project trees in the agent sandbox. */
  agent: AgentService;
  /** Hands tasks to agents on another machine, from any device. */
  handoff: HandoffService;
  /** Reads the person's Linear issues. */
  linear: LinearService;
  steam: SteamService;
  /** Transcribes voice memos with whisper.cpp on this Mac, for the Inbox processor to show. */
  transcriber: Transcriber;
  /** Reads the text in photos with macOS's own recognition, while they are decided on. */
  textReader: TextReader;
  getSettings: () => GtdSettings;
  /** The Action Board's saved views, shared between devices, and the one open on this device. */
  savedViews: SavedViewService;
  saveSettings: (settings: GtdSettings, refreshViews?: boolean) => Promise<void>;
  openFile: (file: TFile) => Promise<void>;
  quickCapture: () => void;
  openInbox: () => void;
  /** Asks for one line of text, resolving to `""` when the prompt is dismissed. */
  /** `value` is what the field starts with. */
  promptForText: (title: string, placeholder: string, value?: string) => Promise<string>;
  /** `details` are filled in already. */
  createAction: (projectId?: string, details?: NewActionDetails) => void;
  scheduleAction: (id: string) => void;
  importActions: (projectId?: string) => void;
  importSubprojects: (parentProjectId?: string) => void;
  createProject: (openAfterCreate?: boolean, parentProjectId?: string, status?: ProjectStatus) => void;
  /** `status` opens the editor with that status already chosen, for a move that needs more first. */
  editAction: (id: string, allowProjectConversion?: boolean, status?: ActionStatus) => void;
  editProject: (id: string) => void;
  showProjectDetail: (id: string) => void;
  /** Opens the Projects board showing only Projects with an issue. */
  showProjectIssues: () => void;
  openSomedayReview: () => void;
  /** Opens the Sitting view, with this Project chosen when no session is running. */
  openSitting: (projectId?: string) => void;
  /** Opens the Sitting view with this checklist chosen when no session is running. */
  openChecklistSitting: (path: string) => void;
  /** Opens the Checklists view on a run, or on the list. */
  openChecklists: (runId?: string) => void;
  /** Shows what delegating a Project tree would hand over, and starts the run. */
  delegateProject: (projectId: string) => Promise<void>;
  /** Plans a Project: the Brainstorm view on it (Purpose, Desired outcome, ideas), then its page. */
  planProject: (projectId: string) => Promise<void>;
  /** The filed Sittings, for telling what a finished Project took. */
  finishedSittings: () => readonly { projectId: string; focusedSeconds: number }[];
  /** Opens the Chat view on the conversation in this note. */
  showChat: (path: string) => Promise<void>;
  /** Opens the Chat view on a new conversation about a Project (attached, saved in its support folder). */
  chatAboutProject: (projectId: string) => Promise<void>;
  /** Opens the Delegate dialog filled in from an earlier run, to start it again. */
  rerunAgentRun: (runId: string) => Promise<void>;
  /** Asks, then deletes an ended agent run, and its results if wanted. */
  deleteAgentRun: (runId: string) => Promise<void>;
}
