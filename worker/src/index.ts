import { handleWorkerRequest, runBlocklistSyncJob, type WorkerEnv } from "./app";
import { D1VoteStore } from "./db";
import { FetchGitHubGateway } from "./githubClient";

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env, {
      store: new D1VoteStore(env.DB),
      github: new FetchGitHubGateway(),
    });
  },

  async scheduled(
    _controller: ScheduledController,
    env: WorkerEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runBlocklistSyncJob(env, {
        store: new D1VoteStore(env.DB),
        github: new FetchGitHubGateway(),
      }),
    );
  },
};
