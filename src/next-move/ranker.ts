import type { ChatGptPlan } from "../ai/chatgpt-plan";
import { parseRanking, rankingInput, RANKING_INSTRUCTIONS, type Ranking, type RankingRequest } from "../domain/next-move-ranking";

/**
 * Asks the ChatGPT plan to order the candidates. Resolves with `null` when the answer had nothing
 * usable; rejects when the plan can't be asked (not signed in, offline, a limit reached).
 */
export async function rankWithPlan(
  plan: ChatGptPlan,
  model: string,
  request: RankingRequest,
  signal: AbortSignal,
): Promise<Ranking | null> {
  const chosen = model || (await plan.listModels())[0];
  if (!chosen) throw new Error("The ChatGPT plan offers no model to ask.");
  let text = "";
  await plan.streamReply(
    {
      model: chosen,
      instructions: RANKING_INSTRUCTIONS,
      input: [{ role: "user", content: rankingInput(request) }],
      reasoning: { effort: "low" },
    },
    (piece) => { text += piece; },
    signal,
  );
  return parseRanking(text, request.candidates, request.answers);
}
