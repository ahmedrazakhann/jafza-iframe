# How Twenty 2.0 works

```mermaid
flowchart TD
    U([Operator]) --> SP["Side panel<br/>login with token · pick payload and agent instruction · Run"]
    SP --> RUN["Run starts inside the extension<br/>fill prompt + instruction + details"]

    RUN --> LLM{{"OpenAI model<br/>via Vercel AI SDK<br/>(only the model connection:<br/>streaming, tool calls, errors)"}}
    LLM <-->|"reasons, calls one tool at a time"| LOOP["Agent loop (our own code)<br/>runs the tools, checks results,<br/>stops repeats, compacts long history"]

    LOOP --> TOOLS

    subgraph TOOLS["Tools the agent has"]
        direction LR
        T1["👀 Look<br/>snapshot · find · read · screenshot"]
        T2["✍️ Fill and click<br/>fill_form · set · click · type · press ·<br/>hover · scroll · wait"]
        T3["🧭 Move<br/>navigate · tabs"]
        T4["🙋 Person<br/>ask_user · done"]
    end

    subgraph LAYER["Browser control layer (no AI inside, same rules every time)"]
        direction TB

        subgraph SEE["1. Extract the page (we do not read raw HTML or DOM)"]
            FR["Puppeteer = frame manager only<br/>finds every frame and its session,<br/>including cross-origin iframes"]
            AX["Chrome accessibility tree<br/>Accessibility.getFullAXTree per frame<br/>role · name · state · value"]
            LAY["Layout snapshot<br/>DOMSnapshot.captureSnapshot joined to the tree<br/>finds clickable elements the tree leaves nameless,<br/>and gives every element its box on screen"]
            OUT["Outline for the model<br/>• a ref on every element<br/>• secrets masked<br/>• after the first view, only what changed"]
            FR --> AX
            AX --> OUT
            LAY --> OUT
        end

        subgraph DO["2. Act on the page"]
            RES["Ref → exact node<br/>same page as shown, or a clear error"]
            GEO["Work out where to click with CDP<br/>DOM.scrollIntoViewIfNeeded · DOM.getContentQuads / getBoxModel ·<br/>Page.getLayoutMetrics · DOM.getNodeForLocation (hit test)<br/>corrected for iframes and CSS zoom"]
            CHK["Is the point clear?<br/>visible · stable · nothing covering it"]
            RISK{"Sensitive?"}
            ACT["Real input<br/>Input.dispatchMouseEvent · dispatchKeyEvent · insertText<br/>sent once, never re-sent"]
            RCP["Receipt<br/>input sent · page reacted · expected value reached"]
            RES --> GEO --> CHK --> RISK
            RISK -- "plain field or click" --> ACT
            RISK -- "submit, send, delete" --> ASK["Ask the operator to approve"]
            RISK -- "payment, declaration,<br/>passwords" --> USER["Left to the operator"]
            ASK -- "approved" --> ACT
            ACT --> RCP
        end

        OUT --> RES
    end

    T1 --> SEE
    T2 --> DO
    T3 --> DO
    T4 --> LOOP

    LAYER <-->|"raw DevTools Protocol commands through chrome.debugger,<br/>sent to each frame's own session"| PAGE[["Target website<br/>(e.g. Dubai Trade declaration)"]]

    RCP --> LOOP
    LOOP --> REP["Report: what was filled, what was left empty and why,<br/>where it stopped"]
    REP --> SP

    SP -. "login and agent instructions<br/>(Bearer token)" .-> BE[("Backend<br/>AdonisJS + Postgres")]
    REG["Admin registry page"] -. "Send to extension:<br/>payload per form" .-> SP

    classDef ai fill:#f3e5f5,stroke:#7b1fa2,color:#4a148c;
    classDef safe fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
    classDef tool fill:#e3f2fd,stroke:#1565c0,color:#0d47a1;
    classDef warn fill:#fff8e1,stroke:#f9a825,color:#6d4c00;
    classDef stop fill:#ffebee,stroke:#c62828,color:#7f0000;
    class LLM,LOOP ai;
    class FR,AX,LAY,OUT,RES,GEO,CHK,ACT,RCP safe;
    class T1,T2,T3,T4 tool;
    class ASK warn;
    class USER stop;
```

## How the page is read and clicked

- **Accessibility tree and layout, not raw DOM.** The model gets what Chrome itself says each field is (role, label, state, value) from the accessibility tree, joined with a layout snapshot that adds each element's box and finds clickable elements the tree leaves unnamed. It does not depend on page markup or class names.
- **Puppeteer finds the frames, nothing else.** Customs portals embed the form in iframes. Puppeteer reports every frame and its session, including cross-origin ones, so the whole form is read. It never finds or clicks elements.
- **Chrome DevTools Protocol for the coordinates.** To click, the layer asks Chrome where the element is (`DOM.getContentQuads`, `DOM.getBoxModel`, after `DOM.scrollIntoViewIfNeeded`), converts it with `Page.getLayoutMetrics`, corrects for iframes and CSS zoom, and checks with a hit test (`DOM.getNodeForLocation`) that nothing covers the point. Only then does it send the click with `Input.dispatchMouseEvent`.
- **Refs instead of selectors.** Each element in the outline gets a ref tied to the exact node and document the agent was shown. If the page reloads, the ref fails with a clear error instead of hitting the wrong element.
- **Short updates.** After the first view, each result carries only what changed.
- **Real input.** Clicks and typing are real browser input, so the portal's own scripts run as they do for a person.

## Tools the agent has

| Group | Tool | What it does |
| --- | --- | --- |
| Look at the page | `snapshot` | Outline of the page with a ref on every element |
| | `find` | Find elements by text or role |
| | `read` | Read the page or one element as text |
| | `screenshot` | Picture of the page (only for models that can see images) |
| Fill and click | `fill_form` | Set several fields in order, stopping at the first error |
| | `set` | Set one field (text, select, checkbox, radio) and read the value back |
| | `click` | Click an element |
| | `type` | Type key by key, for widgets that listen to keys |
| | `press` | Press a key or a combination, such as Enter, Tab or Control+A |
| | `hover` | Move the pointer over an element |
| | `scroll` | Scroll the page or a container, or bring an element into view |
| | `wait` | Wait for text, an element state, a URL or a set time |
| Move around | `navigate` | Go to a URL, back, forward or reload (the navigation rules apply) |
| | `tabs` | List, open, select or close tabs |
| Talk to the person | `ask_user` | Ask the operator a question or hand a step to them |
| | `done` | Finish and report: success, partial or failed, with a summary |

The agent is never given page script, DevTools, or any way to switch off the approval rules.
