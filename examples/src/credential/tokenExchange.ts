/**
 * 按 OAuth token 类型解析模型 API bearer + Redis 缓存。
 *
 * 核心接口：
 *   GET {github.apiBase}/copilot_internal/v2/token
 *   Authorization: token <ghu_...>
 * 返回 { token, expires_at, refresh_in, endpoints: { api } }。
 *
 * 缓存键 copilot_token:{accountId}，TTL = expires_at - now - skew。
 * 用每账号锁避免并发重复交换（"惊群"）。
 */
import type { Redis } from "ioredis";
import { config } from "../common/config.js";

export interface CopilotToken {
  token: string;        // 实际用于模型 API 的 Bearer（含 tid/exp/refresh_in 等内嵌字段）
  expires_at: number;   // epoch 秒
  refresh_in: number;   // 秒
  apiBase: string;      // endpoints.api，例如 https://api.<plan>.githubcopilot.com
}

const cacheKey = (accountId: string) => `copilot_token:${accountId}`;
const lockKey = (accountId: string) => `lock:account:${accountId}`;

/** 解析 bearer：gho_ 直连；ghu_ 调 GitHub 接口换取短效 token。 */
export async function exchange(
  durableToken: string,
  configuredApiBase = "https://api.individual.githubcopilot.com",
): Promise<CopilotToken> {
  if (durableToken.startsWith("gho_")) {
    const now = Math.floor(Date.now() / 1000);
    return {
      token: durableToken,
      expires_at: now + 1800,
      refresh_in: 1800,
      apiBase: configuredApiBase,
    };
  }

  const res = await fetch(config.github.apiBase + config.github.tokenExchangePath, {
    headers: {
      Authorization: `token ${durableToken}`,
      Accept: "application/json",
      "User-Agent": config.upstreamHeaders["User-Agent"],
    },
  });
  if (res.status === 401) throw new LoginExpiredError("OAuth token 失效，需要重新登录。");
  if (!res.ok) throw new Error(`token 交换失败: ${res.status}`);

  const data = (await res.json()) as {
    token: string;
    expires_at: number;
    refresh_in: number;
    endpoints?: { api?: string };
  };
  return {
    token: data.token,
    expires_at: data.expires_at,
    refresh_in: data.refresh_in,
    apiBase: data.endpoints?.api ?? "https://api.individual.githubcopilot.com",
  };
}

/** 读缓存；miss 时抢锁交换并写缓存。供热路径调用。 */
export async function getCopilotToken(
  redis: Redis,
  accountId: string,
  loadCredential: () => Promise<{ token: string; apiBase: string }>,
): Promise<CopilotToken> {
  const cached = await redis.get(cacheKey(accountId));
  if (cached) return JSON.parse(cached) as CopilotToken;

  // 抢每账号锁，避免并发重复交换。
  const locked = await redis.set(lockKey(accountId), "1", "EX", config.refresh.lockTtlSeconds, "NX");
  if (!locked) {
    // 别人正在刷新：短暂退避后读缓存。
    await sleep(150);
    const again = await redis.get(cacheKey(accountId));
    if (again) return JSON.parse(again) as CopilotToken;
  }

  try {
    const credential = await loadCredential();
    const tok = await exchange(credential.token, credential.apiBase);
    const ttl = Math.max(30, tok.expires_at - Math.floor(Date.now() / 1000) - config.refresh.skewSeconds);
    await redis.set(cacheKey(accountId), JSON.stringify(tok), "EX", ttl);
    return tok;
  } finally {
    await redis.del(lockKey(accountId));
  }
}

export class LoginExpiredError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
