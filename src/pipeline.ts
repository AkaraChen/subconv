import type {
  ConvertContext,
  ConvertResult,
  EmitContext,
  EmitResult,
  FetchContext,
  FetchResult,
  MiddlewareMap,
  MiddlewarePoint,
  Next,
  PipelineBaseContext,
} from './types';
import { defaultConvertStage, defaultEmitStage, defaultFetchStage } from './stages';

// ============================================================================
// Middleware Registry
// ============================================================================

export class MiddlewareRegistry {
  private readonly stacks: {
    [P in MiddlewarePoint]: MiddlewareMap[P][];
  } = {
    fetch: [],
    convert: [],
    emit: [],
  };

  register<P extends MiddlewarePoint>(point: P, middleware: MiddlewareMap[P]): this {
    this.stacks[point].push(middleware);
    return this;
  }

  get<P extends MiddlewarePoint>(point: P): readonly MiddlewareMap[P][] {
    return this.stacks[point];
  }

  clear(point?: MiddlewarePoint): void {
    if (point) {
      this.stacks[point].length = 0;
      return;
    }
    this.stacks.fetch.length = 0;
    this.stacks.convert.length = 0;
    this.stacks.emit.length = 0;
  }

  clone(): MiddlewareRegistry {
    const copy = new MiddlewareRegistry();
    copy.stacks.fetch.push(...this.stacks.fetch);
    copy.stacks.convert.push(...this.stacks.convert);
    copy.stacks.emit.push(...this.stacks.emit);
    return copy;
  }
}

export function createRegistry(): MiddlewareRegistry {
  return new MiddlewareRegistry();
}

export const defaultRegistry = createRegistry();

export function registerMiddleware<P extends MiddlewarePoint>(
  point: P,
  middleware: MiddlewareMap[P],
): MiddlewareRegistry {
  return defaultRegistry.register(point, middleware);
}

// ============================================================================
// 3-Stage Onion Pipeline
// ============================================================================

export type StageHandler<TCtx, TResult> = (ctx: TCtx) => Promise<TResult> | TResult;

export type StageMiddleware<TCtx, TResult> = (
  ctx: TCtx,
  next: Next<TResult>,
) => Promise<TResult> | TResult;

export function composeStage<TCtx, TResult>(
  middlewares: readonly StageMiddleware<TCtx, TResult>[],
  core: StageHandler<TCtx, TResult>,
): (ctx: TCtx) => Promise<TResult> {
  return async (ctx: TCtx): Promise<TResult> => {
    let lastIndex = -1;

    const dispatch = async (index: number): Promise<TResult> => {
      if (index <= lastIndex) {
        throw new Error('Middleware called next() multiple times in the same stage.');
      }
      lastIndex = index;

      const middleware = middlewares[index];
      if (!middleware) {
        return await core(ctx);
      }

      return await middleware(ctx, () => dispatch(index + 1));
    };

    return dispatch(0);
  };
}

export interface PipelineOutput {
  fetched: FetchResult;
  ir: ConvertResult;
  emitted: EmitResult;
}

export interface RunPipelineOptions {
  defaultTimeoutMs?: number;
}

export async function runPipeline(
  baseCtx: PipelineBaseContext,
  registry: MiddlewareRegistry,
  options: RunPipelineOptions = {},
): Promise<PipelineOutput> {
  const fetchCtx: FetchContext = {
    ...baseCtx,
    defaultTimeoutMs: options.defaultTimeoutMs ?? 10_000,
  };

  const runFetch = composeStage(registry.get('fetch'), defaultFetchStage);
  const fetched = await runFetch(fetchCtx);

  const convertCtx: ConvertContext = {
    ...baseCtx,
    fetched,
  };
  const runConvert = composeStage(registry.get('convert'), defaultConvertStage);
  const ir = await runConvert(convertCtx);

  const emitCtx: EmitContext = {
    ...baseCtx,
    fetched,
    ir,
  };
  const runEmit = composeStage(registry.get('emit'), defaultEmitStage);
  const emitted = await runEmit(emitCtx);

  return { fetched, ir, emitted };
}
