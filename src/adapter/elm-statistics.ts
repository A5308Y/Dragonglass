import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { CheckInService } from "../check-ins/check-in-service";
import { firstWeek, statistics, type Statistics } from "../domain/statistics";
import type { UsageEntry } from "../domain/usage-log";
import type { SittingService } from "../sitting/sitting-service";
import type { GtdServices } from "../ui/services";
import type { UsageLog } from "../usage/usage-log";
import { localDate } from "../utils/date";
import type { ElmStatisticsEvent } from "./protocol";

/** Hosts the Statistics view. It only shows: there are no commands, so Elm has no port to the host. */
export class ElmStatisticsHost extends ElmSurface<ElmStatisticsEvent> {
  private usage: UsageEntry[] = [];

  constructor(
    private readonly node: HTMLElement,
    private readonly services: GtdServices,
    private readonly sitting: SittingService,
    private readonly checkIns: CheckInService,
    private readonly usageLog: Pick<UsageLog, "read" | "enabled">,
  ) {
    super("Statistics");
    void this.mount();
  }

  refresh(): void {
    this.send({ type: "statistics", statistics: this.statistics() });
  }

  /** Reads the usage log again. It has no change to listen to, so this happens when the view is opened or come back to. */
  async refreshUsage(): Promise<void> {
    await this.readUsage();
    if (!this.closed) this.refresh();
  }

  private async readUsage(): Promise<void> {
    try {
      this.usage = await this.usageLog.read(firstWeek(localDate()));
    } catch (error) {
      // The other graphs don't need it.
      console.error("[Dragonglass] The usage log could not be read.", error);
    }
  }

  private async mount(): Promise<void> {
    await Promise.all([this.sitting.load(), this.checkIns.load(), this.readUsage()]);
    if (this.closed) return;
    const app = Elm.Statistics.init({ node: this.node, flags: this.statistics() });
    this.connect({ fromHost: app.ports.statisticsFromHost });
    this.listen(this.services.repository.index.subscribe(() => this.refresh(), "Statistics"));
    this.listen(this.sitting.subscribe(() => this.refresh()));
    this.listen(this.checkIns.subscribe(() => this.refresh()));
  }

  private statistics(): Statistics {
    const { actions, projects } = this.services.repository.index.getSnapshot();
    return statistics({
      actions,
      projects,
      sessions: this.sitting.getStore().sessions,
      checkIns: this.checkIns.getStore().entries,
      usage: this.usage,
      logging: this.usageLog.enabled,
      today: localDate(),
    });
  }
}
