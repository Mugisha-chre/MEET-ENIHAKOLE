/** Promise-based bridge to the app's own confirm sheet (rendered by <DialogHost/> in App.tsx) so no browser alert/confirm window is ever used. */
export type ConfirmOptions = { title?: string; confirmLabel?: string; cancelLabel?: string; tone?: "danger" | "primary" };
export type DialogRequest = ConfirmOptions & { message: string; resolve: (accepted: boolean) => void };

export function askConfirm(message: string, options: ConfirmOptions = {}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (typeof window === "undefined") { resolve(false); return; }
    window.dispatchEvent(new CustomEvent<DialogRequest>("meet-confirm", { detail: { ...options, message, resolve } }));
  });
}
