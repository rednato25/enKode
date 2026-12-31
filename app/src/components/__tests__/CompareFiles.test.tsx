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

  await user.click(screen.getByRole("button", { name: "Position and sync points of aBD" }));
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
  expect(screen.getByRole("button", { name: "Position and sync points of aBD, 2 sync points" })).toBeTruthy();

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

it.each([
  ["1080p", "F:\\a.mkv|1080p"],
  ["4K Remux", "F:\\a.mkv|4K Remux"],
  ["1080", "F:\\a.mkv|1080|+0"],
  ["2 + 2 @ GRP", "F:\\a.mkv|2 + 2 @ GRP"],
])("keeps the name %s as it is typed", async (typed, line) => {
  const user = userEvent.setup();
  render(<Editor start={"F:\\a.mkv"} />);
  const name = screen.getByLabelText("Name for a.mkv");
  for (let end = 1; end <= typed.length; end += 1) {
    await user.type(name, typed[end - 1]);
    expect(name).toHaveProperty("value", typed.slice(0, end));
  }
  expect(text).toBe(line);
  await user.tab();
  expect(name).toHaveProperty("value", typed);
  expect(screen.getByRole("textbox", { name: `Offset of ${typed}` })).toHaveProperty("value", "0");
});

it("shows a name that was changed from outside", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<CompareFiles text={"F:\\a.mkv|One"} onChange={() => {}} />);
  await user.click(screen.getByLabelText("Name for a.mkv"));
  rerender(<CompareFiles text={"F:\\a.mkv|Two"} onChange={() => {}} />);
  expect(screen.getByLabelText("Name for a.mkv")).toHaveProperty("value", "Two");
});

it("moves the picture of a file by pixels and says so in its row", async () => {
  const user = userEvent.setup();
  render(<Editor start={"F:\\a.mkv|KG|-98"} />);
  await user.click(screen.getByRole("button", { name: "Position and sync points of KG" }));
  await user.click(screen.getByRole("button", { name: "KG: Right one pixel more" }));
  await user.click(screen.getByRole("button", { name: "KG: Right one pixel more" }));
  await user.click(screen.getByRole("button", { name: "KG: Down one pixel less" }));
  expect(text).toBe("F:\\a.mkv|KG ^2,-1|-98");
  await user.click(screen.getByRole("button", { name: "Position and sync points of KG, 2 px right, 1 px up" }));
  expect(screen.getByText("2 px right, 1 px up")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Position and sync points of KG/ }));
  await user.click(screen.getByRole("button", { name: "Reset" }));
  expect(text).toBe("F:\\a.mkv|KG|-98");
});

it("does not take a word for a file", async () => {
  const user = userEvent.setup();
  render(<Editor start="" />);
  await user.type(screen.getByLabelText("Path of a release to add"), "not a path{Enter}");
  expect(screen.getByRole("alert").textContent).toContain("not the path of a file");
  expect(text).toBe("");
});
