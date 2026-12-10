// Melty Karts, ported from https://github.com/clinuxrulz/melty-karts (apps/melty-karts and
// packages/reactive-ecs, commit 1afbccc5d1d8bf2d933061bc35038048954731ec) under the MIT License:
//
// MIT License
//
// Copyright (c) 2024 melty-karts contributors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import "./app.css";
import { Dynamic, For, Show, untrack } from "@solidjs/web";
import { createMasterSystem } from "./systems/MasterSystem";
import { MasterState, RegisteredKeyBindings, RegisteredMasterState, RegisteredSoundEnabled, World } from "./World"; // Karst port (P7): mute keys
import { System } from "./systems/System";
import { Component, createEffect, createMemo, createSignal, onCleanup } from "solid-js"; // Karst port (P7): createEffect, createMemo
import { Howler } from "howler"; // Karst port (P7)
import { lookupString } from "./StringTable"; // Karst port (P7)
import { isTypingTarget } from "./util"; // Karst port (P8)
import { Title } from "@solidjs/meta"; // Karst port (app metadata R6): the document title
import { app } from "./app-config"; // Karst port (app metadata R6): the document title

export default function App() {
  let { ecs, } = World();
  // Karst port (P7): one mute for every screen. SoundEnabled (also the in-game "Sound" checkbox)
  // drives Howler's global mute and is stored across reloads; the bound mute key toggles it.
  let soundEnabled = createMemo(() => ecs.resource(RegisteredSoundEnabled).get("enabled") != 0); // Karst port (P7)
  let setSoundEnabled = (x: boolean) => ecs.setResource(RegisteredSoundEnabled, { enabled: x ? 1 : 0 }); // Karst port (P7)
  createEffect(soundEnabled, (enabled) => { // Karst port (P7)
    Howler.mute(!enabled); // Karst port (P7)
    try { // Karst port (P7)
      window.localStorage.setItem("melty-karts-sound", enabled ? "1" : "0"); // Karst port (P7)
    } catch (e) { // Karst port (P7)
      console.error(e); // Karst port (P7)
    } // Karst port (P7)
  }); // Karst port (P7)
  const onMuteKey = (e: KeyboardEvent) => { // Karst port (P7): ignored while the Key Bindings screen takes keys
    if (isTypingTarget(e)) return; // Karst port (P8)
    if (e.repeat || ecs.resource(RegisteredMasterState).get("masterState") === MasterState.KEY_BINDINGS) return; // Karst port (P7)
    if (e.key.toLowerCase() !== lookupString(ecs.resource(RegisteredKeyBindings).get("muteKey")).toLowerCase()) return; // Karst port (P7)
    setSoundEnabled(!soundEnabled()); // Karst port (P7)
  }; // Karst port (P7)
  document.addEventListener("keydown", onMuteKey); // Karst port (P7)
  onCleanup(() => document.removeEventListener("keydown", onMuteKey)); // Karst port (P7)
  let system = createMasterSystem(ecs);
  let update2 = (sys: System, dt: number) => {
    sys.update?.(dt);
    if (sys.subsystems != undefined) {
      for (let subsystem of sys.subsystems()) {
        update2(subsystem, dt);
      }
    }
  };
  let update = (dt: number) => {
    update2(system, dt);
  };
  let lastT = 0.0;
  let update3 = (t: number) => {
    let dt: number;
    if (lastT == 0.0) {
      dt = 1.0 / 60.0;
    } else {
      dt = (t - lastT) / 1000.0;
    }
    lastT = t;
    update(dt);
    frame = requestAnimationFrame(update3);
  };
  let frame = requestAnimationFrame(update3);
  onCleanup(() => cancelAnimationFrame(frame));
  let UI: Component<{ sys: System, }> = (props) => (
    <>
      {untrack(() => props.sys.ui?.())}
      <For
        each={
          props.sys.subsystems?.() ?? []
        }
      >
        {(item) => (<UI sys={item}/>)}
      </For>
    </>
  );
  let TopLeftOverlayUI: Component<{ sys: System, }> = (props) => (
    <>
      {untrack(() => props.sys?.topLeftOverlayUi?.())}
      <For
        each={
          props.sys.subsystems?.() ?? []
        }
      >
        {(item) => (<TopLeftOverlayUI sys={item}/>)}
      </For>
    </>
  );
  //
  let [isFullscreen, setIsFullscreen] = createSignal(false);
  const onFullscreenChange = () => {
    setIsFullscreen(!!document.fullscreenElement);
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);
  onCleanup(() => document.removeEventListener("fullscreenchange", onFullscreenChange));
  const toggleFullscreen = async () => {
    if (!document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        if (screen.orientation && (screen.orientation as any).lock) {
          await (screen.orientation as any).lock("landscape").catch(() => {
            // Some browsers/devices might reject locking
          });
        }
      } catch (err) {
        console.error("Error attempting to enable full-screen mode:", err);
      }
    } else {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
        if (screen.orientation && screen.orientation.unlock) {
          screen.orientation.unlock();
        }
      }
    }
  };
  //
  return (
    // Karst port (P6): app.css scopes its reset to this class, so Helm keeps its padding.
    <div class="melty-karts" style={{
      "position": "absolute",
      "left": "0",
      "top": "0",
      "bottom": "0",
      "right": "0",
    }}>
      {/* Karst port (app metadata R6): the document title, from src/app-config.ts */}
      <Title>{app.name}</Title>
      <div style={{ position: "absolute", top: "10px", left: "10px", "z-index": 100 }}>
        <button
          onClick={toggleFullscreen}
          style={{
            background: "rgba(0,0,0,0.5)",
            color: "white",
            border: "1px solid white",
            padding: "4px 8px",
            "border-radius": "4px",
            "margin-bottom": "8px",
            cursor: "pointer",
            // Karst port (P13): the page font, from app.css
            "font-size": "12px"
          }}
        >
          {isFullscreen() ? "Exit Fullscreen" : "Fullscreen"}
        </button>
        {/* Karst port (P7): the Mute/Unmute button, styled like Fullscreen */}
        <button
          onClick={() => setSoundEnabled(!soundEnabled())}
          style={{
            background: "rgba(0,0,0,0.5)",
            color: "white",
            border: "1px solid white",
            padding: "4px 8px",
            "border-radius": "4px",
            "margin-bottom": "8px",
            "margin-left": "4px",
            cursor: "pointer",
            // Karst port (P13): the page font, from app.css
            "font-size": "12px"
          }}
        >
          {soundEnabled() ? "Mute" : "Unmute"}
        </button>
        <br/>
        <TopLeftOverlayUI sys={system}/>
      </div>
      <UI sys={system}/>
    </div>
  );
}
