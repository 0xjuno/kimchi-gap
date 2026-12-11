// Solana holdings for an address: SPL and Token-2022 balances plus native SOL, read straight from
// JSON-RPC with fetch (no signing, no transactions). Wallet connect uses the injected provider
// (Phantom-compatible window.solana) only to learn the public key.

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

export interface Holding { mint: string; amount: number }

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!res.ok) throw new Error(`RPC ${res.status}`);
  const j = (await res.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

type ParsedAccounts = { value: { account: { data: { parsed: { info: { mint: string; tokenAmount: { uiAmount: number | null } } } } } }[] };

export async function fetchHoldings(owner: string, rpcUrl = DEFAULT_RPC): Promise<Holding[]> {
  const out = new Map<string, number>();
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await rpc<ParsedAccounts>(rpcUrl, "getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    for (const v of r.value) {
      const info = v.account.data.parsed.info;
      const amt = info.tokenAmount.uiAmount ?? 0;
      if (amt > 0) out.set(info.mint, (out.get(info.mint) ?? 0) + amt);
    }
  }
  const bal = await rpc<{ value: number }>(rpcUrl, "getBalance", [owner, { commitment: "confirmed" }]);
  if (bal.value > 0) out.set(WSOL_MINT, (out.get(WSOL_MINT) ?? 0) + bal.value / 1e9);
  return [...out].map(([mint, amount]) => ({ mint, amount })).sort((a, b) => b.amount - a.amount);
}

interface InjectedProvider { isPhantom?: boolean; connect: (o?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toString(): string } }>; publicKey?: { toString(): string } | null }

export function injectedProvider(): InjectedProvider | null {
  const w = window as unknown as { solana?: InjectedProvider; phantom?: { solana?: InjectedProvider } };
  return w.phantom?.solana ?? w.solana ?? null;
}

/** Ask the injected wallet for its public key. Returns null when no wallet is installed or the user declines. */
export async function connectWallet(): Promise<string | null> {
  const p = injectedProvider();
  if (!p) return null;
  try {
    const r = await p.connect();
    return r.publicKey.toString();
  } catch {
    return null;
  }
}

export const looksLikeAddress = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s.trim());
