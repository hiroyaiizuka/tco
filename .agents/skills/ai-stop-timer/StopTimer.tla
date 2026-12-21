---------------------------- MODULE StopTimer ----------------------------
EXTENDS Sequences
CONSTANT Mode
VARIABLES pc, owner, saved, visible, statusTimers, statusRun, sent, before,
          runsBefore, view, onScreen, offScreen, todo, inst, done, requests,
          after, reply, result

world == <<owner, saved, visible>>
query == <<statusTimers, statusRun, sent>>
plan == <<before, runsBefore, view, onScreen, offScreen, todo, inst>>
effects == <<done, requests>>
answer == <<after, reply, result>>
vars == <<pc, world, query, plan, effects, answer>>

Init ==
  /\ pc = "statusTimers" /\ owner = "A" /\ saved = {"iA"} /\ visible \in {{}, {"iA"}}
  /\ statusTimers = {} /\ statusRun = "-" /\ sent = <<>>
  /\ before = {} /\ runsBefore = "-" /\ view = "-"
  /\ onScreen = {} /\ offScreen = {} /\ todo = {} /\ inst = "-"
  /\ done = {} /\ requests = <<>>
  /\ after = {} /\ reply = {} /\ result = "-"

\* CLI exit, UI start and persistence may intervene at these awaits.
Gap == pc \in {"statusTimers","statusRun","send","resolve","before","runsBefore",
               "background","remove","request","resume","offScreen","hydrate",
               "after","reply","result"}
EndA ==
  /\ Gap /\ owner = "A" /\ owner' = "-"
  /\ UNCHANGED <<pc, saved, visible, query, plan, effects, answer>>
StartB ==
  /\ Gap /\ owner = "-" /\ owner' = "B"
  /\ UNCHANGED <<pc, saved, visible, query, plan, effects, answer>>
SaveB ==
  /\ Gap /\ owner # "A" /\ "iB" \notin (saved \cup done)
  /\ saved' = saved \cup {"iB"} /\ visible' \in {visible, visible \cup {"iB"}}
  /\ UNCHANGED <<pc, owner, query, plan, effects, answer>>
RetireOldTimer ==
  /\ pc \in {"send","resolve","before","runsBefore","background"}
  /\ owner # "A" /\ "iA" \in saved
  /\ saved' = saved \ {"iA"} /\ visible' = visible \ {"iA"}
  /\ UNCHANGED <<pc, owner, query, plan, effects, answer>>

ReadStatusTimers ==
  /\ pc = "statusTimers" /\ statusTimers' = saved /\ pc' = "statusRun"
  /\ UNCHANGED <<world, statusRun, sent, plan, effects, answer>>
ReadStatusRuns ==
  /\ pc = "statusRun" /\ statusRun' = owner /\ pc' = "send"
  /\ UNCHANGED <<world, statusTimers, sent, plan, effects, answer>>
Conflict == statusRun # "A" /\ ("iB" \in statusTimers \/ statusRun = "B")
Send ==
  /\ pc = "send"
  /\ IF Mode = "disabled" \/ (Mode # "bypass" /\ Conflict)
     THEN /\ sent' = <<>> /\ pc' = "end"
          /\ result' = IF Mode = "disabled" THEN "not_running" ELSE "run_replaced"
     ELSE /\ sent' = <<"tc-task-demo","A">> /\ pc' = "resolve" /\ UNCHANGED result
  /\ UNCHANGED <<world, statusTimers, statusRun, plan, effects, after, reply>>
ResolveTask ==
  /\ pc = "resolve" /\ sent[1] = "tc-task-demo" /\ pc' = "before"
  /\ UNCHANGED <<world, query, plan, effects, answer>>
ReadBefore ==
  /\ pc = "before" /\ before' = saved /\ pc' = "runsBefore"
  /\ UNCHANGED <<world, query, runsBefore, view, onScreen, offScreen, todo, inst, effects, answer>>
ReadRuns ==
  /\ pc = "runsBefore"
  /\ IF before = {}
     THEN /\ pc' = "end" /\ result' = "not_running" /\ UNCHANGED runsBefore
     ELSE /\ runsBefore' = owner /\ pc' = "view" /\ UNCHANGED result
  /\ UNCHANGED <<world, query, before, view, onScreen, offScreen, todo, inst, effects, after, reply>>
ChooseView ==
  /\ pc = "view" /\ view' = IF visible = {} THEN "background" ELSE "owner"
  /\ pc' = IF visible = {} THEN "background" ELSE "onScreen"
  /\ UNCHANGED <<world, query, before, runsBefore, onScreen, offScreen, todo, inst, effects, answer>>
OnScreen ==
  /\ pc \in {"onScreen","background"} /\ onScreen' = visible /\ todo' = visible
  /\ pc' = IF visible = {} THEN "offScreen" ELSE "stop"
  /\ UNCHANGED <<world, query, before, runsBefore, view, offScreen, inst, effects, answer>>
ReadOffScreen ==
  /\ pc = "offScreen" /\ offScreen' = saved \ onScreen /\ todo' = offScreen'
  /\ pc' = IF todo' = {} THEN "after" ELSE "hydrate"
  /\ UNCHANGED <<world, query, before, runsBefore, view, onScreen, inst, effects, answer>>
StopInstance ==
  /\ pc \in {"stop","hydrate"} /\ inst' \in todo /\ todo' = todo \ {inst'}
  /\ IF Mode = "guard" /\ inst' # "iA"
     THEN /\ pc' = "resume" /\ UNCHANGED done
     ELSE /\ pc' = "remove" /\ done' = done \cup {inst'}
  /\ UNCHANGED <<world, query, before, runsBefore, view, onScreen, offScreen, requests, answer>>
RemoveRecord ==
  /\ pc = "remove" /\ saved' = saved \ {inst} /\ pc' = "request"
  /\ UNCHANGED <<owner, visible, query, plan, effects, answer>>
\* No await from sibling test through manager lookup and handle.stop.
RequestStop ==
  /\ pc = "request" /\ pc' = "resume"
  /\ requests' = IF (visible \ done) = {} /\ owner # "-" /\ (Mode # "guard" \/ owner = sent[2])
                 THEN Append(requests, owner) ELSE requests
  /\ UNCHANGED <<world, query, plan, done, answer>>
Resume ==
  /\ pc = "resume"
  /\ pc' = IF inst \in onScreen
           THEN IF todo = {} THEN "offScreen" ELSE "stop"
           ELSE IF todo = {} THEN "after" ELSE "hydrate"
  /\ UNCHANGED <<world, query, plan, effects, answer>>
ReadAfter ==
  /\ pc = "after" /\ after' = saved /\ pc' = "reply"
  /\ UNCHANGED <<world, query, plan, effects, reply, result>>
Respond ==
  /\ pc = "reply" /\ reply' = before \ after /\ pc' = "result"
  /\ UNCHANGED <<world, query, plan, effects, after, result>>
CheckResponse ==
  /\ pc = "result" /\ pc' = "end"
  /\ result' = IF after # {} THEN "stop_failed"
               ELSE IF runsBefore = "B" \/ (reply \ statusTimers) # {} THEN "run_replaced" ELSE "ok"
  /\ UNCHANGED <<world, query, plan, effects, after, reply>>
Finish == pc = "end" /\ UNCHANGED vars

Next == EndA \/ StartB \/ SaveB \/ RetireOldTimer \/ ReadStatusTimers \/ ReadStatusRuns
        \/ Send \/ ResolveTask \/ ReadBefore \/ ReadRuns \/ ChooseView \/ OnScreen
        \/ ReadOffScreen \/ StopInstance \/ RemoveRecord \/ RequestStop \/ Resume
        \/ ReadAfter \/ Respond \/ CheckResponse \/ Finish

StopA == (pc = "end" /\ owner = "A") =>
         (done = {"iA"} /\ requests = <<"A">> /\ result = "ok")
RejectConflict == (Conflict /\ pc \notin {"statusTimers","statusRun","send"}) =>
                  (sent = <<>> /\ done = {} /\ requests = <<>> /\ result = "run_replaced")
ProtectTimer == "iB" \notin done
ProtectRun == \A i \in DOMAIN requests : requests[i] # "B"
=============================================================================
