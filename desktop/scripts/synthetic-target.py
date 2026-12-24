#!/usr/bin/env python3
"""P3 human-gate synthetic target window.

Run:  .venv/bin/python desktop/scripts/synthetic-target.py

A visible counter window used for the 100-action real-input check (design §7):
  * click on the blue area  -> click counter +1
  * drag inside the area    -> last drag reported
  * scroll wheel            -> scroll counter +1
  * type in the entry       -> typed text shown in the title of the counter

Every event is also printed as one JSON line on stdout so the operator can
compare the target-side event with the `cmd_id` recorded by the session log.
The script never touches the network and never executes app actions.
"""
from __future__ import annotations

import json
import time
import tkinter as tk


def emit(kind: str, **fields: object) -> None:
    print(json.dumps({"ts": round(time.time(), 3), "kind": kind, **fields}, ensure_ascii=False), flush=True)


class Harness:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        root.title("MiniSkydive P3 Target Harness")
        root.geometry("640x480+120+120")
        self.clicks = 0
        self.scrolls = 0
        self.last_drag = ""
        self.last_text = ""

        self.status = tk.Label(root, text="clicks: 0   scrolls: 0", font=("Helvetica", 18))
        self.status.pack(pady=8)

        self.canvas = tk.Canvas(root, width=560, height=220, bg="#4a90e2")
        self.canvas.pack(padx=20, pady=8)
        self.canvas.create_text(280, 110, text="SYNTHETIC TARGET\nclick / drag here",
                                fill="white", font=("Helvetica", 20), justify="center")
        self.canvas.bind("<Button-1>", self.on_click)
        self.canvas.bind("<B1-Motion>", self.on_drag)
        self.canvas.bind("<MouseWheel>", self.on_scroll)
        self.canvas.bind("<Button-4>", self.on_scroll)   # X11 wheel up
        self.canvas.bind("<Button-5>", self.on_scroll)   # X11 wheel down

        self.entry = tk.Entry(root, font=("Helvetica", 16))
        self.entry.pack(fill="x", padx=20, pady=8)
        self.entry.bind("<KeyRelease>", self.on_key)
        self.entry.focus_set()

        self.drag_label = tk.Label(root, text="drag: (none)", font=("Helvetica", 12))
        self.drag_label.pack()

    def refresh(self) -> None:
        self.status.config(text=f"clicks: {self.clicks}   scrolls: {self.scrolls}")

    def on_click(self, event: tk.Event) -> None:
        self.clicks += 1
        self.refresh()
        emit("click", x=event.x_root, y=event.y_root, count=self.clicks)

    def on_drag(self, event: tk.Event) -> None:
        self.last_drag = f"({event.x_root},{event.y_root})"
        self.drag_label.config(text=f"drag: {self.last_drag}")
        emit("drag", x=event.x_root, y=event.y_root)

    def on_scroll(self, event: tk.Event) -> None:
        self.scrolls += 1
        self.refresh()
        emit("scroll", delta=getattr(event, "delta", 0), x=event.x_root, y=event.y_root,
             count=self.scrolls)

    def on_key(self, event: tk.Event) -> None:
        text = self.entry.get()
        if text != self.last_text:
            self.last_text = text
            emit("type", text=text)


def main() -> None:
    root = tk.Tk()
    harness = Harness(root)
    root.after(100, lambda: emit("ready", window="MiniSkydive P3 Target Harness"))
    root.mainloop()
    emit("closed", clicks=harness.clicks, scrolls=harness.scrolls)


if __name__ == "__main__":
    main()
