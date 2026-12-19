import '../middlewares';
import { createHandler } from './app';
import type { Env } from './types';

const handleRequest = createHandler();

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
