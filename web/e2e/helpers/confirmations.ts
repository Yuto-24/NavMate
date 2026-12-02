import { expect, type Dialog, type Page } from "@playwright/test";

export async function expectConfirmation(
  page: Page,
  message: string | null,
  operation: () => Promise<void>,
  answer: "accept" | "dismiss" = "accept",
) {
  const seen: { type: string; message: string }[] = [];
  const handle = async (dialog: Dialog) => {
    const actual = { type: dialog.type(), message: dialog.message() };
    seen.push(actual);
    if (answer === "accept" && seen.length === 1 && actual.type === "confirm" && actual.message === message) {
      await dialog.accept();
    } else {
      await dialog.dismiss();
    }
  };
  page.on("dialog", handle);
  try {
    await operation();
    expect(seen).toEqual(message === null ? [] : [{ type: "confirm", message }]);
  } finally {
    page.off("dialog", handle);
  }
}
