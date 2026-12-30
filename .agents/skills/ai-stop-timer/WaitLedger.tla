---------------------------- MODULE WaitLedger ----------------------------
EXTENDS Sequences
CONSTANT Fault
VARIABLES kind, report, stopped, cli, shell, note, successor, marker, recorded,
          bEnded, state, outcome, newer, warning

actual == <<kind, report, stopped, cli, shell, note, successor>>
disk == <<marker, recorded, bEnded, state>>
wait == <<outcome, newer, warning>>
vars == <<actual, disk, wait>>

Init ==
  /\ kind \in {"session","ordinary","conversation"}
  /\ report = FALSE /\ stopped = FALSE /\ cli = FALSE /\ shell = FALSE
  /\ note = "-" /\ successor = FALSE
  /\ marker = (kind = "session" /\ Fault # "legacy")
  /\ recorded = FALSE /\ bEnded = FALSE /\ state = "-"
  /\ outcome = "-" /\ newer = "-" /\ warning = "-"

Open == outcome = "-"
Report ==
  /\ Open /\ ~report /\ report' = TRUE
  /\ UNCHANGED <<kind, stopped, cli, shell, note, successor, disk, wait>>
Stop ==
  /\ Open /\ ~stopped /\ ~cli /\ ~shell /\ stopped' = TRUE
  /\ UNCHANGED <<kind, report, cli, shell, note, successor, disk, wait>>
CliExit ==
  /\ Open /\ kind = "session" /\ ~cli /\ ~shell /\ cli' = TRUE
  /\ recorded' = (marker /\ Fault # "sameStatus")
  /\ UNCHANGED <<kind, report, stopped, shell, note, successor, marker, bEnded, state, wait>>
WriteLog ==
  /\ Open /\ (cli \/ shell) /\ note = "-" /\ note' \in {"saved","failed"}
  /\ state' = IF shell THEN note' ELSE state
  /\ UNCHANGED <<kind, report, stopped, cli, shell, successor, marker, recorded, bEnded, wait>>
TerminalExit ==
  /\ Open /\ ~shell /\ shell' = TRUE
  /\ state' = "saving"
  /\ UNCHANGED <<kind, report, stopped, cli, note, successor, marker, recorded, bEnded, wait>>
SettleLog ==
  /\ Open /\ shell /\ state = "saving" /\ note # "-"
  /\ state' = note
  /\ UNCHANGED <<actual, marker, recorded, bEnded, wait>>
StartNext ==
  /\ Open /\ (cli \/ shell) /\ ~successor /\ successor' = TRUE
  /\ bEnded' = (Fault = "mix" /\ recorded)
  /\ UNCHANGED <<kind, report, stopped, cli, shell, note, marker, recorded, state, wait>>

\* A stable read in AiWaitService.lookAt. A changed ledger forces a new look.
ByReport == kind # "conversation" /\ ~marker /\ report
ReadWait ==
  /\ Open
  /\ outcome' = IF state = "saving" THEN "waiting"
                ELSE IF shell \/ recorded \/ ByReport THEN "done"
                ELSE IF successor THEN "replaced" ELSE "waiting"
  /\ newer' = IF successor /\ state # "saving" THEN "B" ELSE "-"
  /\ warning' = IF outcome' # "done" THEN "-"
                ELSE IF ~shell /\ ~recorded THEN "terminal-still-open"
                ELSE IF note # "saved" THEN "log-unavailable" ELSE "-"
  /\ UNCHANGED <<actual, disk>>
Finish == ~Open /\ UNCHANGED vars
Next == Report \/ Stop \/ CliExit \/ WriteLog \/ TerminalExit \/ SettleLog \/ StartNext \/ ReadWait \/ Finish

NoEarly == (kind = "session" /\ ~cli /\ ~shell) => outcome # "done"
NoHang == (cli /\ ~shell /\ note = "saved" /\ ~report /\ ~Open) => outcome = "done"
Separate == ~bEnded /\ ((~Open /\ successor /\ state # "saving") => newer = "B")
Ordinary == (kind = "ordinary" /\ ~shell /\ report /\ ~Open)
            => (outcome = "done" /\ warning = "terminal-still-open")
Conversation == (kind = "conversation" /\ ~shell) => outcome # "done"
LogPending == state = "saving" => outcome \in {"-","waiting"}
LogSettled == (state \in {"saved","failed"} /\ ~Open) => outcome = "done"
=============================================================================
