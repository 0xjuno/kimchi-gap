// Jupiter Plugin (https://developers.jup.ag/docs/tool-kits/plugin): a swap form with its own wallet
// connect. The user reviews and signs in their own wallet; this app never holds a key or a transaction.
const SRC = "https://plugin.jup.ag/plugin-v1.js";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
type Init = { displayMode: "modal"; formProps?: { initialInputMint?: string; initialOutputMint?: string; initialAmount?: string; swapMode?: "ExactIn" | "ExactOut" | "ExactInOrOut" } };
declare global { interface Window { Jupiter?: { init: (p: Init) => void } } }

let loading: Promise<void> | null = null;
function load(): Promise<void> {
  if (window.Jupiter) return Promise.resolve();
  if (!loading) loading = new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = SRC; s.defer = true; s.onload = () => ok(); s.onerror = () => { loading = null; fail(new Error("Jupiter Plugin did not load")); };
    document.head.append(s);
  });
  return loading;
}

/** Open the Jupiter swap form, prefilled. The plugin reads initialAmount in base units (checked
 *  12-14: "1000" for a 6-decimal token showed 0.001), so `amount` in token units is scaled by `decimals`. */
export async function openSwap(inputMint: string, outputMint: string, amount?: number, decimals?: number): Promise<void> {
  await load();
  const base = amount && decimals !== undefined ? BigInt(Math.floor(amount * 10 ** Math.min(decimals, 9))) * 10n ** BigInt(Math.max(decimals - 9, 0)) : null;
  window.Jupiter!.init({ displayMode: "modal", formProps: { initialInputMint: inputMint, initialOutputMint: outputMint, initialAmount: base ? base.toString() : undefined, swapMode: "ExactIn" } });
}
