import { ElmSurface } from "obsidian-elm-kit";
import { Elm } from "../../.generated/elm-runtime.js";
import type { CheckInService } from "../check-ins/check-in-service";
import { statistics, type Statistics } from "../domain/statistics";
import type { SittingService } from "../sitting/sitting-service";
import type { GtdServices } from "../ui/services";
import { localDate } from "../utils/date";
import type { ElmStatisticsEvent } from "./protocol";

/** Hosts the Statistics view. It only shows: there are no commands, so Elm has no port to the host. */
export class ElmStatisticsHost extends ElmSurface<ElmStatisticsEvent> {
  constructor(
    private readonly node: HTMLElement,
    private readonly services: GtdServices,
    private readonly sitting: SittingService,
    private readonly checkIns: CheckInService,
  ) {
    super("Statistics");
    void this.mount();
  }

  refresh(): void {
    this.send({ type: "statistics", statistics: this.statistics() });
  }

  private async mount(): Promise<void> {
    await Promise.all([this.sitting.load(), this.checkIns.load()]);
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
      today: localDate(),
    });
  }
}
