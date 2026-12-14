# How Twenty fills a form

A plain-language view of what the assistant does from the moment the user presses Run until it hands the form back.
Green steps happen on their own, yellow steps wait or ask, red steps are always the user's.

```mermaid
flowchart TD
    %% ---------- Start ----------
    A["👤 User opens the Dubai Trade declaration page"] --> B["📋 User pastes the shipment details<br/>(JSON or XML) and clicks Run"]
    B --> C["🧠 Twenty assistant starts"]

    %% ---------- Understand ----------
    subgraph S1["1. Understand the page"]
        C --> D["👀 Reads the page like a person would:<br/>fields, dropdowns, buttons, sections,<br/>including the form embedded inside the portal"]
        D --> E["🔗 Matches each field to the details<br/>by meaning, not just exact wording"]
    end

    %% ---------- Decide ----------
    subgraph S2["2. Decide the next action"]
        E --> F{"What kind of field?"}
        F -->|"Simple text / standalone choices"| G["✍️ Fill several at once"]
        F -->|"Field that changes others<br/>(e.g. Regime → Declaration Type,<br/>Country → Port → Shipping Line)"| H["☝️ One action at a time,<br/>then wait for the page to update"]
        F -->|"Search / lookup popup<br/>(e.g. Vessel search)"| I["🔍 Open popup, search, pick the match"]
    end

    %% ---------- Safety ----------
    subgraph S3["3. Safety check before acting"]
        G & H & I --> J{"Is this action sensitive?"}
        J -->|"Normal: typing, selecting, opening lists"| K["✅ Proceed"]
        J -->|"Submit / send / delete"| L["🙋 Ask the user to approve first"]
        J -->|"Payment, declaration checkbox,<br/>passwords, login"| M["⛔ Never done by the assistant:<br/>always left to the user"]
        L -->|"Approved"| K
        L -->|"Declined"| R
    end

    %% ---------- Act precisely ----------
    subgraph S4["4. Act precisely, like a real user"]
        K --> N["🎯 Finds the exact spot on screen,<br/>even when the portal is zoomed in or out"]
        N --> O{"Is the spot clear?<br/>(nothing covering it)"}
        O -->|"Yes"| P["🖱️ Real mouse click / real typing"]
        O -->|"No"| Q["🔁 Waits and retries safely.<br/>Nothing is clicked by mistake"]
    end

    %% ---------- Verify ----------
    subgraph S5["5. Check the result"]
        P --> T["🔎 Reads the value back and notes<br/>what changed on the page<br/>(new fields, lists loaded)"]
        T --> U{"Did it work?"}
        U -->|"Yes"| V{"More fields on this step?"}
        U -->|"Page rebuilt the field"| D
        Q --> W{"Still blocked?"}
        W -->|"No"| P
        W -->|"Yes"| X["⌨️ Tries the keyboard instead,<br/>or hands that one field to the user"]
        X --> V
    end

    V -->|"Yes"| F
    V -->|"No"| Y{"Which step is this?"}

    %% ---------- Steps ----------
    subgraph S6["6. Move through the wizard"]
        Y -->|"Steps 1–3:<br/>General Info, Shipping, Invoice"| Z["✔️ Re-checks filled values,<br/>then presses Next (saves as draft)"]
        Z --> D
        Y -->|"Step 4: Payment Details"| R["🛑 Stops. Fills only given data.<br/>Does NOT press Next.<br/>Does NOT tick the declaration."]
    end

    %% ---------- Finish ----------
    R --> END["📄 Reports to the user:<br/>what was filled, what was left empty and why,<br/>where it stopped. User reviews and submits."]

    STOP["⏹️ User can press Stop at any time"] -.-> C

    classDef safe fill:#e8f5e9,stroke:#2e7d32,color:#1b5e20;
    classDef warn fill:#fff8e1,stroke:#f9a825,color:#6d4c00;
    classDef stop fill:#ffebee,stroke:#c62828,color:#7f0000;
    class K,P,T,Z safe;
    class L,Q,X warn;
    class M,R,STOP stop;
```

## The six stages

1. **Understand.** It reads the page and matches fields to the details by meaning.
2. **Decide.** Simple fields are filled together; fields that change other fields are done one at a time.
3. **Safety.** Submitting asks first. Payment and the declaration are always the user's.
4. **Act precisely.** It clicks like a real person and checks nothing covers the spot, even on a zoomed portal.
5. **Check.** It reads every value back and recovers when the page reloads a field.
6. **Finish.** It stops at Payment Details; the user reviews and submits.
