import type { MountedSession, SessionScreen } from "@opencode/plugin/gui";
import type { CatalogModel } from "../../shared/types.js";

async function computeSelectionKey(model: {
  readonly providerID: string;
  readonly id: string;
  readonly variants?: ReadonlyArray<{ readonly id: string } | string>;
}): Promise<string> {
  const variantIds = (model.variants ?? []).map((v) => (typeof v === "string" ? v : v.id));
  const bytes = new TextEncoder().encode(JSON.stringify([model.providerID, model.id, variantIds]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function selectModelInComposer(options: {
  readonly ctx: { readonly sessions: { readonly current: () => MountedSession | undefined }; readonly toast: { readonly show: (opts: any) => void } };
  readonly session: MountedSession;
  readonly screen: SessionScreen;
  readonly model: CatalogModel;
  readonly variantIndex?: number | "";
  readonly signal?: AbortSignal;
  readonly onSelected?: () => void;
}): Promise<boolean> {
  const { ctx, session, screen, model, variantIndex = "", signal, onSelected } = options;
  const currentSession = ctx.sessions.current();
  if (currentSession && (currentSession.key !== session.key || currentSession.visit !== session.visit)) {
    ctx.toast.show({
      variant: "error",
      title: "Session changed",
      description: "Re-open Model Studio in the active session before selecting a model.",
    });
    return false;
  }

  const requestedVariantId =
    variantIndex === "" ? undefined : model.variants?.[Number(variantIndex)];

  try {
    let trusted: { readonly id: string; readonly providerID: string; readonly variants: ReadonlyArray<{ readonly id: string }> } | undefined;
    try {
      const { data: native } = await session.server.client.model.list(
        { location: { directory: session.directory } },
        ...(signal ? [{ signal }] : []),
      );
      const after = ctx.sessions.current();
      if (after && (after.key !== session.key || after.visit !== session.visit)) return false;

      const list = Array.isArray(native)
        ? (native as Array<{ id: string; providerID: string; variants?: Array<{ id: string }> }>)
        : [];
      const refs = await Promise.all(
        list.map(async (item) => ({
          key: await computeSelectionKey(item),
          id: item.id,
          providerID: item.providerID,
          variants: item.variants ?? [],
        })),
      );
      // Prefer exact selectionKey match, then fall back to exact (providerID, id) match
      // so background variant/metadata refreshes never break switching.
      trusted =
        refs.find((item) => item.key === model.selectionKey) ??
        refs.find((item) => item.providerID === model.providerID && item.id === model.id);
    } catch {
      // Transient model.list() failure: try direct composer selection below.
      trusted = {
        id: model.id,
        providerID: model.providerID,
        variants: (model.variants ?? []).map((id) => ({ id })),
      };
    }

    if (!trusted) {
      throw new Error(`${model.providerID}/${model.id} is not currently loaded in this session.`);
    }

    const variant =
      requestedVariantId && trusted.variants.some((v) => v.id === requestedVariantId)
        ? requestedVariantId
        : undefined;

    const selected = await screen.composer.setModel({
      providerID: trusted.providerID,
      modelID: trusted.id,
      ...(variant === undefined ? {} : { variant }),
    });
    if (!selected) {
      throw new Error(`Composer rejected ${trusted.providerID}/${trusted.id}.`);
    }
    if (variant === undefined) {
      try {
        screen.composer.setVariant(undefined);
      } catch {
        // best-effort when model has no variants
      }
    }
    onSelected?.();
    return true;
  } catch (err: any) {
    ctx.toast.show({
      variant: "error",
      title: "Could not select model",
      description: err?.message || "Refresh models and try again.",
    });
    return false;
  }
}
