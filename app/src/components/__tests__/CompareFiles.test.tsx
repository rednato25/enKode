import { useState } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { CompareFiles } from "../final/CompareFiles";

afterEach(cleanup);

let text = "";

function Editor({ start }: { start: string }) {
  const [value, setValue] = useState(start);
  text = value;
  return <CompareFiles text={value} onChange={setValue} />;
}

it("adds sync points under a file and writes a point once both frames are typed", async () => {
  const user = userEvent.setup();
  render(<Editor start={"F:\\a.mkv|aBD|-722\nF:\\b.mkv|LSt"} />);

  await user.click(screen.getByRole("button", { name: "Sync points of aBD" }));
  const points = within(screen.getByRole("group", { name: "Sync points of aBD" }));
  await user.type(points.getByLabelText("Frame in Source"), "46000");
  expect(text).toBe("F:\\a.mkv|aBD|-722\nF:\\b.mkv|LSt");
  expect(points.getByRole("button", { name: "Add point" })).toHaveProperty("disabled", true);

  await user.type(points.getByLabelText("Same picture in aBD"), "46120");
  expect(text).toBe("F:\\a.mkv|aBD @46000=46120|-722\nF:\\b.mkv|LSt");

  await user.click(points.getByRole("button", { name: "Add point" }));
  await user.type(points.getAllByLabelText("Frame in Source")[1], "90000");
  await user.type(points.getAllByLabelText("Same picture in aBD")[1], "90310");
  expect(text).toBe("F:\\a.mkv|aBD @46000=46120 @90000=90310|-722\nF:\\b.mkv|LSt");
  expect(screen.getByRole("button", { name: "Sync points of aBD, 2 set" })).toBeTruthy();

  await user.click(points.getByRole("button", { name: "Remove sync point 1 of aBD" }));
  expect(text).toBe("F:\\a.mkv|aBD @90000=90310|-722\nF:\\b.mkv|LSt");
});

it("keeps the points out of the name field and through a rename", async () => {
  const user = userEvent.setup();
  render(<Editor start={"F:\\a.mkv|Web @460=512"} />);
  const name = screen.getByLabelText("Name for a.mkv");
  expect(name).toHaveProperty("value", "Web");
  await user.type(name, "DL");
  expect(text).toBe("F:\\a.mkv|WebDL @460=512");
});
