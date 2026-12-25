module Atlas.DayReport exposing (Input, inputDecoder, render, summary)

{-| Markdown for the day report: when things get done, what follows a good or a poor night, which
Actions get done, what gets picked in "What to do next?" and which of Dragonglass's views lead to
something.

The same numbers come as a note for the vault (`render`) and as a text to hand to someone else
(`summary`), which leaves out titles, contexts, modes, links and single days.

Like meals and check-ins, what happens before 4:00 belongs to the evening before.

-}

import Atlas.CheckIns as CheckIns exposing (CheckIn)
import Atlas.Day as Day exposing (Day, Range)
import Atlas.Dragonglass as Dragonglass exposing (Action, Change, Pickings, Sitting, Visit)
import Atlas.Moods as Moods exposing (Feeling)
import Atlas.Numbers as Numbers
import Atlas.Report as Report
import Atlas.Star as Star
import Atlas.Stats as Stats exposing (Comparison)
import Atlas.Summary exposing (Metric, NightMetrics)
import Atlas.Weekday as Weekday
import Atlas.Zone as Zone exposing (Zone)
import Dict exposing (Dict)
import Json.Decode as D
import Kit.Date


type alias Input =
    { today : Day

    -- "2026-12-22 21:30"
    , generated : String
    , minDays : Int
    , zone : Zone
    , actions : List Action
    , sittings : List Sitting

    -- How someone felt, from filled-in check-ins only.
    , feelings : List CheckIn

    -- Moods from those and from the earlier mood check-ins.
    , moods : List { time : Int, mood : Int }

    -- Moods with the feelings beside them, likewise from both.
    , felt : List Felt
    , checkInCount : Int
    , pickings : List Pickings

    -- One per device and month.
    , usage : List { visits : List Visit, changes : List Change }
    }


{-| What a check-in said beyond energy and stress, whichever dialog it is from.
-}
type alias Felt =
    { time : Int, mood : Maybe Int, feelings : List Feeling }


inputDecoder : D.Decoder Input
inputDecoder =
    D.map2 (\build moods -> build (Moods.live moods)) inputWithoutMoods (D.field "moods" (D.list Moods.decoder))


inputWithoutMoods : D.Decoder (List Moods.Mood -> Input)
inputWithoutMoods =
    D.map8
        (\today generated minDays zone actions sittings checkInsText usage moods ->
            let
                checkIns =
                    CheckIns.parse checkInsText

                felt mood entry =
                    { time = entry.time, mood = mood, feelings = entry.feelings }
            in
            { today = today
            , generated = generated
            , minDays = minDays
            , zone = zone
            , actions = List.filterMap identity actions
            , sittings = Dragonglass.parseSittings sittings
            , feelings = List.filter (not << .quick) checkIns
            , moods = CheckIns.moodRatings checkIns moods
            , felt =
                List.map (\m -> felt (Just m.mood) m) moods
                    ++ List.map (\c -> felt c.mood c) checkIns
                    |> List.sortBy .time
            , checkInCount = List.length moods + List.length checkIns
            , pickings = Dragonglass.parsePickings checkInsText
            , usage = List.map (Dragonglass.parseUsage zone) usage
            }
        )
        (D.field "today" Day.decoder)
        (D.field "generated" D.string)
        (D.field "minDays" D.int)
        (D.field "zone" Zone.decoder)
        (D.field "actions" (D.list (D.maybe Dragonglass.actionDecoder)))
        (D.field "sittings" D.string)
        (D.field "checkIns" D.string)
        (D.field "usage" (D.list D.string))


{-| The note. `nights` is keyed by `Day.toInt` of the day a night ended on.
-}
render : Dict Int NightMetrics -> Input -> String
render nights input =
    let
        facts =
            gather nights input
    in
    [ [ "# Day report"
      , ""
      , "Generated " ++ Kit.Date.display input.generated ++ " from " ++ basis facts ++ ". Regenerate with **Dragonglass GTD: Create day report**; this note is overwritten."
      , ""
      , "> [!info] How to read this"
      , "> Everything here goes together, which doesn't mean that one thing causes the other: a free weekend or a holiday changes sleep and work alike. Today isn't counted, since it isn't over, and days on which nothing was ticked off count as 0."
      , "> **Bold** differences are unlikely to be chance alone (their rough 95% interval leaves out 0). ⚠︎ marks numbers from fewer than " ++ String.fromInt input.minDays ++ " days or Actions: a first impression at most."
      , ""
      ]
    , standsOut facts
    , timesSection facts
    , nightsSection facts
    , feelingsSection facts
    , actionsSection facts (contextTables facts)
    , oldestSection facts
    , pickedSection facts
    , viewsSection facts
    ]
        |> List.concat
        |> String.join "\n"


{-| The numbers alone, to give to someone else.
-}
summary : Dict Int NightMetrics -> Input -> String
summary nights input =
    let
        facts =
            gather nights input
    in
    [ [ "# Day report, numbers only"
      , ""
      , "From " ++ basis facts ++ ". Totals and averages: no titles, contexts, notes or single days. **Bold** differences are unlikely to be chance alone; ⚠︎ marks fewer than " ++ String.fromInt input.minDays ++ " days or Actions."
      , ""
      ]
    , standsOut facts
    , timesSection facts
    , nightsSection facts
    , actionsSection facts []
    , pickedSection facts
    , viewsSection facts
    ]
        |> List.concat
        |> String.join "\n"



-- WHAT THERE IS


type alias Facts =
    { input : Input

    -- Completions, not cancellations, on finished days.
    , done : List { day : Day, minutes : Int }
    , focus : List { day : Day, minutes : Int, sitting : Sitting }
    , feelings : List { day : Day, minutes : Int, checkIn : CheckIn }
    , moods : List { day : Day, minutes : Int, mood : Int }
    , felt : List { day : Day, minutes : Int, checkIn : Felt }
    , nights : Dict Int NightMetrics

    -- From the first completion or Sitting to yesterday.
    , doneDays : List Day
    , focusDays : List Day
    }


gather : Dict Int NightMetrics -> Input -> Facts
gather nights input =
    let
        yesterday =
            Day.add -1 input.today

        placed time =
            { day = CheckIns.dayOf input.zone time, minutes = (Zone.toLocal input.zone time).minutes }

        over entry =
            Day.toInt entry.day <= Day.toInt yesterday

        done =
            input.actions
                |> List.filter (\a -> a.status == "done")
                |> List.filterMap .completed
                |> List.map placed
                |> List.filter over

        focus =
            input.sittings
                |> List.map
                    (\s ->
                        let
                            at =
                                placed s.start
                        in
                        { day = at.day, minutes = at.minutes, sitting = s }
                    )
                |> List.filter over

        feelings =
            input.feelings
                |> List.map
                    (\c ->
                        let
                            at =
                                placed c.time
                        in
                        { day = at.day, minutes = at.minutes, checkIn = c }
                    )
                |> List.filter over

        moods =
            input.moods
                |> List.map
                    (\m ->
                        let
                            at =
                                placed m.time
                        in
                        { day = at.day, minutes = at.minutes, mood = m.mood }
                    )
                |> List.filter over

        felt =
            input.felt
                |> List.map
                    (\m ->
                        let
                            at =
                                placed m.time
                        in
                        { day = at.day, minutes = at.minutes, checkIn = m }
                    )
                |> List.filter over

        since list =
            case List.minimum (List.map Day.toInt list) of
                Just first ->
                    Day.days { start = Day.fromInt first, end = yesterday }

                Nothing ->
                    []
    in
    { input = input
    , done = done
    , focus = focus
    , feelings = feelings
    , moods = moods
    , felt = felt
    , nights = nights
    , doneDays = since (List.map .day done)
    , focusDays = since (List.map .day focus)
    }


basis : Facts -> String
basis facts =
    [ Just (plural (List.length facts.done) "finished Action" ++ " in " ++ plural (List.length facts.doneDays) "day")
    , Just (plural (List.length facts.focus) "Sitting")
    , Just (plural facts.input.checkInCount "check-in")
    , Just (plural (Dict.size facts.nights) "night")
    ]
        |> List.filterMap identity
        |> joinWith " and "



-- WHAT STANDS OUT


standsOut : Facts -> List String
standsOut facts =
    let
        found =
            List.filterMap identity
                [ busiestTime facts
                , bestFocusTime facts
                , mostUsefulView facts
                ]
                ++ (splits facts (measures facts) |> List.concatMap (\s -> List.filterMap (clearSentence facts s.poorer) s.rows))
    in
    [ "## What stands out", "" ]
        ++ (if List.isEmpty found then
                [ "Nothing yet. This needs a few more weeks of data." ]

            else
                List.map (\line -> "- " ++ line) found
           )
        ++ [ "" ]


busiestTime : Facts -> Maybe String
busiestTime facts =
    let
        total =
            List.length facts.done
    in
    if total < facts.input.minDays then
        Nothing

    else
        blocks
            |> List.map (\b -> ( List.length (List.filter (within b) facts.done), b ))
            |> best Tuple.first
            |> Maybe.map (\( n, b ) -> "Most Actions are ticked off **" ++ b.phrase ++ "**: " ++ percent n total ++ " of them.")


{-| The time of day whose Sittings reach their goal clearly more often than the others'.
-}
bestFocusTime : Facts -> Maybe String
bestFocusTime facts =
    let
        judged =
            List.filter (\f -> f.sitting.outcome /= Nothing) facts.focus

        reached =
            List.map
                (\f ->
                    if achieved f then
                        1

                    else
                        0
                )

        against block =
            List.partition (within block) judged
                |> (\( inside, outside ) -> Stats.compare (metric "Goal reached" "" True) (reached inside) (reached outside))
    in
    blocks
        |> List.map (\b -> ( b, against b ))
        |> List.filter (\( _, c ) -> clear facts c && Maybe.withDefault 0 c.diff > 0)
        |> best (\( _, c ) -> Maybe.withDefault 0 c.diff)
        |> Maybe.map
            (\( b, c ) ->
                "Sittings reach their goal more often **"
                    ++ b.phrase
                    ++ "**: "
                    ++ share c.withMean
                    ++ ", against "
                    ++ share c.withoutMean
                    ++ " at other times."
            )


share : Maybe Float -> String
share value =
    Report.fixed 0 (100 * Maybe.withDefault 0 value) ++ "%"


{-| Unlikely to be chance, with enough on both sides to say so.
-}
clear : Facts -> Comparison -> Bool
clear facts c =
    min c.withN c.withoutN >= facts.input.minDays && Stats.isClear c


mostUsefulView : Facts -> Maybe String
mostUsefulView facts =
    viewRows facts
        |> List.filter (\r -> r.visits >= facts.input.minDays && r.useful /= Nothing)
        |> best (\r -> toFloat (Maybe.withDefault 0 r.useful) / toFloat r.visits)
        |> Maybe.map
            (\r ->
                "The view that leads to something most often is **"
                    ++ r.name
                    ++ "**: "
                    ++ percent (Maybe.withDefault 0 r.useful) r.visits
                    ++ " of its visits."
            )


clearSentence : Facts -> String -> Comparison -> Maybe String
clearSentence facts poorer c =
    if clear facts c then
        Just ("The day after " ++ poorer ++ ": " ++ c.metric.label ++ " " ++ Report.difference c ++ " on average.")

    else
        Nothing



-- TIMES


type alias Block =
    { label : String, phrase : String, from : Int, to : Int }


blocks : List Block
blocks =
    [ Block "4:00–9:00" "before 9:00" 4 9
    , Block "9:00–12:00" "between 9:00 and 12:00" 9 12
    , Block "12:00–15:00" "between 12:00 and 15:00" 12 15
    , Block "15:00–18:00" "between 15:00 and 18:00" 15 18
    , Block "18:00–22:00" "between 18:00 and 22:00" 18 22
    , Block "22:00–4:00" "after 22:00" 22 28
    ]


within : Block -> { a | minutes : Int } -> Bool
within block entry =
    let
        minutes =
            if entry.minutes < 4 * 60 then
                entry.minutes + 24 * 60

            else
                entry.minutes
    in
    minutes >= block.from * 60 && minutes < block.to * 60


timesSection : Facts -> List String
timesSection facts =
    if List.isEmpty facts.done && List.isEmpty facts.focus then
        [ "## When things get done", "", "No finished Actions or Sittings yet.", "" ]

    else
        [ "## When things get done"
        , ""
        , "Actions count when they were ticked off, which can be later than when they were done."
        , ""
        ]
            ++ table [ "Time", "Actions done", "Sittings", "Goal reached", "Energy (1–5)", "Mood (1–5)" ]
                (blocks
                    |> List.map
                        (\b ->
                            let
                                done =
                                    List.length (List.filter (within b) facts.done)
                            in
                            [ b.label
                            , String.fromInt done ++ " (" ++ percent done (List.length facts.done) ++ ")"
                            ]
                                ++ focusCells (List.filter (within b) facts.focus)
                                ++ [ feltCell (.checkIn >> .energy) (List.filter (within b) facts.feelings)
                                   , feltCell (.mood >> Just) (List.filter (within b) facts.moods)
                                   ]
                        )
                )
            ++ table [ "Day", "Actions done a day", "Focused time a day", "Goal reached", "Energy (1–5)", "Mood (1–5)" ]
                (List.range 0 6
                    |> List.map
                        (\index ->
                            let
                                on list =
                                    List.filter (\e -> Day.weekday e.day == index) list

                                daysOf =
                                    List.filter (\d -> Day.weekday d == index) >> List.length

                                focused =
                                    on facts.focus
                            in
                            [ Weekday.name index
                            , perDay Report.fixed (toFloat (List.length (on facts.done))) (daysOf facts.doneDays)
                            , perDay (\_ -> Numbers.duration) (List.sum (List.map (.sitting >> .minutes) focused)) (daysOf facts.focusDays)
                            , goalCell focused
                            , feltCell (.checkIn >> .energy) (on facts.feelings)
                            , feltCell (.mood >> Just) (on facts.moods)
                            ]
                        )
                )


perDay : (Int -> Float -> String) -> Float -> Int -> String
perDay show total days =
    if days == 0 then
        "–"

    else
        show 1 (total / toFloat days)


focusCells : List { a | sitting : Sitting } -> List String
focusCells list =
    [ String.fromInt (List.length list), goalCell list ]


goalCell : List { a | sitting : Sitting } -> String
goalCell list =
    case List.filter (\f -> f.sitting.outcome /= Nothing) list of
        [] ->
            "–"

        judged ->
            percent (List.length (List.filter achieved judged)) (List.length judged) ++ " of " ++ String.fromInt (List.length judged)


achieved : { a | sitting : Sitting } -> Bool
achieved entry =
    entry.sitting.outcome == Just "achieved"


feltCell : (a -> Maybe Int) -> List a -> String
feltCell get list =
    let
        given =
            List.filterMap get list
    in
    case Stats.mean (List.map toFloat given) of
        Just mean ->
            Report.fixed 1 mean ++ " (n=" ++ String.fromInt (List.length given) ++ ")"

        Nothing ->
            "–"



-- NIGHTS


type alias Split =
    { poorer : String, heading : String, rows : List Comparison }


{-| Days after the poorer half of the nights against days after the better half, once by sleep score
and once by length.
-}
splits : Facts -> List Measure -> List Split
splits facts compared =
    [ split facts compared "a night with a sleep score below your median" "By sleep score" (\n _ -> n) .sleepScore
    , split facts compared "a night shorter than your median" "By time asleep" (\_ n -> n) .totalSleep
    ]
        |> List.filterMap identity


split : Facts -> List Measure -> String -> String -> (String -> String -> String) -> (NightMetrics -> Maybe Int) -> Maybe Split
split facts compared poorer heading pickUnit get =
    let
        value day =
            Dict.get (Day.toInt day) facts.nights |> Maybe.andThen get |> Maybe.map toFloat

        show median =
            pickUnit (Report.fixed 0 median) (Numbers.duration median)

        days =
            Dict.keys facts.nights |> List.map Day.fromInt |> List.filter (\d -> Day.toInt d < Day.toInt facts.input.today)
    in
    Numbers.median (List.filterMap value days)
        |> Maybe.map
            (\median ->
                let
                    after isPoorer measure =
                        measure.days
                            |> List.filter (\d -> Maybe.map (\v -> (v < median) == isPoorer) (value d) |> Maybe.withDefault False)
                            |> List.filterMap measure.on
                in
                { poorer = poorer
                , heading = heading ++ " (your median: " ++ show median ++ ")"
                , rows = List.map (\m -> Stats.compare m.metric (after True m) (after False m)) compared
                }
            )


type alias Measure =
    { metric : Metric, days : List Day, on : Day -> Maybe Float }


{-| A measure of a day rather than of a night, so there is nothing to read from the night.
-}
metric : String -> String -> Bool -> Metric
metric label unit higherIsBetter =
    Metric label label unit higherIsBetter (always Nothing)


measures : Facts -> List Measure
measures facts =
    let
        doneOn =
            count (List.map (\d -> ( Day.toInt d.day, 1 )) facts.done)

        focusOn =
            count (List.map (\f -> ( Day.toInt f.day, f.sitting.minutes )) facts.focus)
    in
    [ { metric = metric "Actions done" "" True, days = facts.doneDays, on = \day -> Just (Dict.get (Day.toInt day) doneOn |> Maybe.withDefault 0) }
    , { metric = metric "Focused time" "min" True, days = facts.focusDays, on = \day -> Just (Dict.get (Day.toInt day) focusOn |> Maybe.withDefault 0) }
    , averageADay "Energy (1–5)" True facts.feelings (.checkIn >> .energy)
    , averageADay "Mood (1–5)" True facts.moods (.mood >> Just)
    , averageADay "Stress (1–5)" False facts.feelings (.checkIn >> .stress)
    ]


{-| The average of a day's entries, on the days that have any.
-}
averageADay : String -> Bool -> List { a | day : Day } -> ({ a | day : Day } -> Maybe Int) -> Measure
averageADay label higherIsBetter list get =
    let
        means =
            list
                |> List.filterMap (\f -> Maybe.map (Tuple.pair (Day.toInt f.day)) (get f))
                |> List.foldl (\( day, value ) -> Dict.update day (Maybe.withDefault [] >> (::) (toFloat value) >> Just)) Dict.empty
                |> Dict.map (\_ values -> Stats.mean values)
    in
    { metric = metric label "" higherIsBetter
    , days = Dict.keys means |> List.map Day.fromInt
    , on = \day -> Dict.get (Day.toInt day) means |> Maybe.andThen identity
    }


{-| What came up in the check-ins, the most frequent first. Only in the note: feelings are too personal for the
numbers for someone else.
-}
feelingsSection : Facts -> List String
feelingsSection facts =
    let
        with name =
            List.filter (\f -> List.any (.name >> (==) name) f.checkIn.feelings) facts.felt

        times =
            with >> List.length
    in
    case Moods.feelingNames (List.map .checkIn facts.felt) |> List.sortBy (\name -> ( -(times name), name )) of
        [] ->
            []

        names ->
            [ "## How you felt", "", "The feelings from your check-ins, how strong they were and the average mood that went with them.", "" ]
                ++ table [ "Feeling", "Times", "Strength (1–10)", "Mood (1–5)" ]
                    (List.map
                        (\name ->
                            [ feelingCell name
                            , String.fromInt (times name)
                            , feltCell (.checkIn >> strengthOf name) (with name)
                            , feltCell (.checkIn >> .mood) (with name)
                            ]
                        )
                        names
                    )
                ++ starSection facts (List.filter (\name -> List.member name Star.rays) names)


strengthOf : String -> Felt -> Maybe Int
strengthOf name checkIn =
    List.filter (\f -> f.name == name) checkIn.feelings |> List.head |> Maybe.andThen .strength


{-| When the star's feelings come up. Only check-ins that used the star say that a feeling wasn't there; those from
before it, and those with the 1 to 5 alone, don't.
-}
starSection : Facts -> List String -> List String
starSection facts names =
    let
        onStar =
            List.filter
                (\f -> List.any (\feeling -> feeling.strength /= Nothing || feeling.name == Star.neutral) f.checkIn.feelings)
                facts.felt

        inBlocks =
            blocks
                |> List.map (\b -> ( b.label, List.filter (within b) onStar ))
                |> List.filter (\( _, list ) -> not (List.isEmpty list))

        shareWith name list =
            percent (List.length (List.filter (.checkIn >> strengthOf name >> (/=) Nothing) list)) (List.length list)

        measure name =
            averageADay (Star.label name)
                (List.member name [ "freude", "zuneigung" ])
                onStar
                (.checkIn >> strengthOf name >> Maybe.withDefault 0 >> Just)
    in
    if List.isEmpty names then
        []

    else
        [ "### By time of day", "", "The share of the check-ins at that time that had the feeling. The number of check-ins is in brackets.", "" ]
            ++ table ("Feeling" :: List.map (\( label, list ) -> label ++ " (" ++ String.fromInt (List.length list) ++ ")") inBlocks)
                (List.map (\name -> Star.label name :: List.map (\( _, list ) -> shareWith name list) inBlocks) names)
            ++ (case splits facts (List.map measure names) of
                    [] ->
                        []

                    found ->
                        [ "### After a good or a poor night", "", "The average strength on the day after, 0 to 10, where a feeling that you didn't mark counts as 0. The number of days is in brackets.", "" ]
                            ++ List.concatMap (splitTable facts) found
               )


feelingCell : String -> String
feelingCell =
    Star.label >> Moods.capitalize >> Report.cell


count : List ( Int, Float ) -> Dict Int Float
count =
    List.foldl (\( key, n ) -> Dict.update key (Maybe.withDefault 0 >> (+) n >> Just)) Dict.empty


nightsSection : Facts -> List String
nightsSection facts =
    [ "## After a good or a poor night", "" ]
        ++ (case splits facts (measures facts) of
                [] ->
                    [ "No nights to compare with yet. They come from Oura: **Dragonglass GTD: Import Oura data**.", "" ]

                found ->
                    [ "The day after a night in the poorer half of your nights, against the day after one in the better half. The number of days is in brackets.", "" ]
                        ++ List.concatMap (splitTable facts) found
           )


splitTable : Facts -> Split -> List String
splitTable facts s =
    [ "**" ++ s.heading ++ "**", "" ]
        ++ table [ "On the day after", "Poorer night", "Better night", "Difference", "95% CI" ]
            (List.map
                (\c ->
                    [ c.metric.label ++ warning facts (min c.withN c.withoutN)
                    , Report.withN c.metric c.withMean c.withN
                    , Report.withN c.metric c.withoutMean c.withoutN
                    , Report.difference c
                    , Report.interval c
                    ]
                )
                s.rows
            )



-- ACTIONS


{-| Actions old enough to say whether two weeks were enough. Waiting and Calendar Actions aren't
up to the person, so they are left out.
-}
cohort : Facts -> List Action
cohort facts =
    facts.input.actions
        |> List.filter
            (\a ->
                List.member a.status [ "next", "done", "cancelled" ]
                    && (Maybe.map (\d -> Day.diff d facts.input.today > soonDays) a.created |> Maybe.withDefault False)
            )


soonDays : Int
soonDays =
    14


doneSoon : Zone -> Action -> Bool
doneSoon zone action =
    action.status
        == "done"
        && (Maybe.map2 (\created completed -> Day.diff created (CheckIns.dayOf zone completed) <= soonDays) action.created action.completed
                |> Maybe.withDefault False
           )


actionsSection : Facts -> List String -> List String
actionsSection facts more =
    if List.isEmpty (cohort facts) then
        [ "## Which Actions get done", "", "No Action is older than two weeks yet.", "" ]

    else
        [ "## Which Actions get done"
        , ""
        , "Next Actions created more than two weeks ago, and what became of them. Waiting and Calendar Actions are left out. Estimates, energy and modes are often filled in later, and only on Actions still open then, which makes those rows look slower than they are."
        , ""
        ]
            ++ groupTable facts "Size" sizeOf sizeOrder
            ++ groupTable facts "Energy needed" energyOf [ "Low", "Normal", "High" ]
            ++ more


contextTables : Facts -> List String
contextTables facts =
    groupTable facts "Context" (.context >> Maybe.withDefault "None") []
        ++ (if List.any (\a -> a.mode /= Nothing) (cohort facts) then
                groupTable facts "Mode" (.mode >> Maybe.withDefault "None") []

            else
                []
           )


sizeOrder : List String
sizeOrder =
    [ "Up to 15 min", "Up to 30 min", "Up to 1 h", "Longer", "No estimate" ]


sizeOf : Action -> String
sizeOf action =
    case action.estimate of
        Nothing ->
            "No estimate"

        Just minutes ->
            if minutes <= 15 then
                "Up to 15 min"

            else if minutes <= 30 then
                "Up to 30 min"

            else if minutes <= 60 then
                "Up to 1 h"

            else
                "Longer"


{-| Dragonglass leaves the property out for normal energy.
-}
energyOf : Action -> String
energyOf action =
    case action.energy of
        Just "low" ->
            "Low"

        Just "high" ->
            "High"

        _ ->
            "Normal"


{-| In the order given, or the largest group first when there is none.
-}
groupTable : Facts -> String -> (Action -> String) -> List String -> List String
groupTable facts title key order =
    let
        groups =
            cohort facts
                |> List.foldr (\a -> Dict.update (key a) (Maybe.withDefault [] >> (::) a >> Just)) Dict.empty

        sorted =
            if List.isEmpty order then
                Dict.toList groups |> List.sortBy (\( name, list ) -> ( -(List.length list), name ))

            else
                List.filterMap (\name -> Dict.get name groups |> Maybe.map (Tuple.pair name)) order

        having status =
            List.filter (\a -> a.status == status) >> List.length >> String.fromInt
    in
    table [ title, "Actions", "Done within 2 weeks", "Done", "Let go", "Still open" ]
        (List.map
            (\( name, list ) ->
                [ Report.cell name ++ warning facts (List.length list)
                , String.fromInt (List.length list)
                , percent (List.length (List.filter (doneSoon facts.input.zone) list)) (List.length list)
                , having "done" list
                , having "cancelled" list
                , having "next" list
                ]
            )
            sorted
        )


oldestSection : Facts -> List String
oldestSection facts =
    let
        old =
            cohort facts
                |> List.filter (\a -> a.status == "next")
                |> List.filterMap (\a -> Maybe.map (Tuple.pair a) a.created)
                |> List.sortBy (Tuple.second >> Day.toInt)
    in
    if List.isEmpty old then
        []

    else
        [ "## Open the longest", "", "Maybe one of them wants a smaller first step, or can be let go.", "" ]
            ++ (List.take 10 old
                    |> List.map
                        (\( a, created ) ->
                            "- [["
                                ++ withoutExtension a.path
                                ++ "|"
                                ++ fileName a.path
                                ++ "]], since "
                                ++ date created
                                ++ " ("
                                ++ plural (Day.diff created facts.input.today // 7) "week"
                                ++ ")"
                        )
               )
            ++ [ "" ]


fileName : String -> String
fileName path =
    String.split "/" (withoutExtension path) |> List.reverse |> List.head |> Maybe.withDefault path


withoutExtension : String -> String
withoutExtension path =
    if String.endsWith ".md" path then
        String.dropRight 3 path

    else
        path



-- WHAT TO DO NEXT?


pickedSection : Facts -> List String
pickedSection facts =
    let
        pickings =
            facts.input.pickings

        taken =
            List.filterMap .chosen pickings |> List.map .bucket

        finished =
            List.concatMap .finished pickings |> List.map .bucket

        dismissed =
            List.concatMap .dismissed pickings

        times bucket =
            List.filter (\b -> bucketName b == bucket) >> List.length

        buckets =
            Dict.fromList (List.map (\b -> ( bucketName b, () )) (taken ++ dismissed))
                |> Dict.keys
                |> List.sortBy (\b -> -(times b taken + times b dismissed))
    in
    if List.isEmpty pickings then
        [ "## What gets picked in What to do next?", "", "No check-ins yet.", "" ]

    else
        [ "## What gets picked in What to do next?"
        , ""
        , "Of "
            ++ plural (List.length pickings) "check-in"
            ++ ", "
            ++ String.fromInt (List.length taken)
            ++ " led to a pick, and "
            ++ plural (List.length finished) "Action"
            ++ " got finished right there."
        , ""
        ]
            ++ (if List.isEmpty buckets then
                    []

                else
                    table [ "Suggestion", "Picked", "Set aside" ]
                        (List.map
                            (\b -> [ b, String.fromInt (times b taken), String.fromInt (times b dismissed) ])
                            buckets
                        )
               )
            ++ awayLines facts


bucketName : String -> String
bucketName bucket =
    case bucket of
        "actions" ->
            "An Action"

        "process" ->
            "Processing"

        "sitting" ->
            "A Sitting"

        "checklists" ->
            "A checklist"

        "body" ->
            "Food, a walk or a break"

        "reading" ->
            "The reading list"

        "wildcard" ->
            "Something else"

        _ ->
            "From your lists"


awayLines : Facts -> List String
awayLines facts =
    let
        reasons =
            List.concatMap .away facts.input.pickings

        asked =
            List.length (List.filter (\p -> not (List.isEmpty p.away)) facts.input.pickings)
    in
    if List.isEmpty reasons then
        []

    else
        [ "### What keeps you away", "", "Named in " ++ plural asked "check-in" ++ ":", "" ]
            ++ (List.map (\( key, name ) -> ( List.length (List.filter ((==) key) reasons), name )) awayNames
                    |> List.filter (\( n, _ ) -> n > 0)
                    |> List.sortBy (Tuple.first >> negate)
                    |> List.map (\( n, name ) -> "- " ++ name ++ ": " ++ String.fromInt n ++ "×")
               )
            ++ [ "" ]


{-| The reasons as Dragonglass words them (`AWAY_REASON_TEXT` in its `check-in.ts`).
-}
awayNames : List ( String, String )
awayNames =
    [ ( "trust", "I don't trust the list" )
    , ( "options", "Too many options" )
    , ( "energy", "Not enough energy" )
    , ( "obligations", "I didn't want to be reminded" )
    , ( "unclear", "Tasks not clear enough" )
    , ( "known", "I already knew what to do" )
    , ( "leisure", "I needed time off" )
    ]



-- VIEWS


type alias ViewRow =
    { name : String
    , visits : Int
    , medianMinutes : Float

    -- Visits that led to something; `Nothing` where the log can't tell.
    , useful : Maybe Int
    , changes : Int
    }


{-| Visits to the same view with a shorter gap than this are one visit: a look at another window
or a pause shouldn't make a view look busier than it is.
-}
sameVisit : Int
sameVisit =
    10 * 60000


mergeVisits : List Visit -> List Visit
mergeVisits visits =
    List.sortBy .start visits
        |> List.foldl
            (\visit merged ->
                case merged of
                    last :: earlier ->
                        if last.view == visit.view && visit.start - last.end < sameVisit then
                            { last | end = max last.end visit.end } :: earlier

                        else
                            visit :: merged

                    [] ->
                        [ visit ]
            )
            []


viewRows : Facts -> List ViewRow
viewRows facts =
    let
        choices =
            List.concatMap (\p -> List.filterMap identity [ p.chosen ] ++ p.finished) facts.input.pickings |> List.map .time

        sessions =
            List.concatMap (\s -> [ s.start, s.end ]) facts.input.sittings

        -- The log's times are cut to the minute.
        during visit time =
            time >= visit.start - 60000 && time <= visit.end + 60000

        useful changes visit =
            List.any (during visit) (changes |> List.filter (\c -> c.view == Just visit.view) |> List.map .time)
                || (visit.view == "next-move" && List.any (during visit) choices)
                || (visit.view == "sitting" && List.any (during visit) sessions)

        judged =
            facts.input.usage
                |> List.concatMap (\device -> mergeVisits device.visits |> List.map (\v -> ( v, useful device.changes v )))

        changesFrom view =
            facts.input.usage |> List.concatMap .changes |> List.filter (\c -> c.view == Just view) |> List.length
    in
    viewNames
        |> List.filterMap
            (\( view, name, kept ) ->
                case List.filter (\( v, _ ) -> v.view == view) judged of
                    [] ->
                        Nothing

                    visits ->
                        Just
                            { name = name
                            , visits = List.length visits
                            , medianMinutes =
                                let
                                    lengths =
                                        List.map (\( v, _ ) -> toFloat (v.end - v.start) / 60000) visits
                                in
                                Numbers.median lengths |> Maybe.withDefault (List.sum lengths)
                            , useful =
                                if kept then
                                    Just (List.length (List.filter Tuple.second visits))

                                else
                                    Nothing
                            , changes = changesFrom view
                            }
            )
        |> List.sortBy (.visits >> negate)


{-| The log's name for a view, Dragonglass's own, and whether what is done there leaves a trace the
report can see. Ticking a checklist, reading a feed and chatting leave none.
-}
viewNames : List ( String, String, Bool )
viewNames =
    [ ( "action-board", "Action Board", True )
    , ( "next-move", "What to do next?", True )
    , ( "inbox", "Inbox", True )
    , ( "projects", "Projects", True )
    , ( "project-review", "Project Review", True )
    , ( "someday-review", "Someday/Maybe Review", True )
    , ( "sitting", "Sitting", True )
    , ( "brainstorm", "Brainstorm", True )
    , ( "feeds", "Feeds", False )
    , ( "checklists", "Checklists", False )
    , ( "chat", "Chat", False )
    ]


viewsSection : Facts -> List String
viewsSection facts =
    case viewRows facts of
        [] ->
            [ "## Which views help", "", "Dragonglass's usage log has no entries yet. It starts with the first Dragonglass version that keeps one, unless it is switched off in Dragonglass's settings.", "" ]

        rows ->
            [ "## Which views help"
            , ""
            , "A visit led to something when an Action, a Project or an Inbox Item was changed from it, a suggestion was picked or a Sitting started or ended. Feeds, Checklists and Chat show –, since reading, ticking and chatting leave no trace here. A view that is only looked at can still be useful."
            , ""
            ]
                ++ table [ "View", "Visits", "Median time", "Led to something", "Changes" ]
                    (List.map
                        (\r ->
                            [ r.name ++ warning facts r.visits
                            , String.fromInt r.visits
                            , Numbers.duration r.medianMinutes
                            , Maybe.map (\n -> percent n r.visits) r.useful |> Maybe.withDefault "–"
                            , String.fromInt r.changes
                            ]
                        )
                        rows
                    )
                ++ feedsLines facts


{-| What became of the things taken over from Feeds. An Inbox Item keeps its id as an Action.
-}
feedsLines : Facts -> List String
feedsLines facts =
    let
        taken =
            facts.input.usage
                |> List.concatMap .changes
                |> List.filter (\c -> c.view == Just "feeds" && c.change == "created")
                |> List.map .id

        byId =
            Dict.fromList (List.map (\a -> ( a.id, a.status )) facts.input.actions)

        having status =
            List.length (List.filter (\id -> Dict.get id byId == Just status) taken)
    in
    if List.isEmpty taken then
        []

    else
        [ plural (List.length taken) "thing"
            ++ " taken over from Feeds: "
            ++ String.fromInt (having "done")
            ++ " done, "
            ++ String.fromInt (having "next")
            ++ " open as Next Actions, "
            ++ String.fromInt (List.length taken - having "done" - having "next")
            ++ " let go or still in the Inbox."
        , ""
        ]



-- HELPERS


table : List String -> List (List String) -> List String
table header rows =
    let
        line cells =
            "| " ++ String.join " | " cells ++ " |"
    in
    [ line header
    , "|---|" ++ String.repeat (List.length header - 1) "---:|"
    ]
        ++ List.map line rows
        ++ [ "" ]


warning : Facts -> Int -> String
warning facts n =
    if n < facts.input.minDays then
        " ⚠︎"

    else
        ""


percent : Int -> Int -> String
percent part whole =
    if whole == 0 then
        "–"

    else
        String.fromInt (round (100 * toFloat part / toFloat whole)) ++ "%"


plural : Int -> String -> String
plural n noun =
    String.fromInt n
        ++ " "
        ++ noun
        ++ (if n == 1 then
                ""

            else
                "s"
           )


{-| "a, b and c".
-}
joinWith : String -> List String -> String
joinWith last list =
    case List.reverse list of
        (final :: (_ :: _)) as reversed ->
            String.join ", " (List.reverse (List.drop 1 reversed)) ++ last ++ final

        _ ->
            String.join "" list


date : Day -> String
date =
    Day.toString >> Kit.Date.display


best : (a -> comparable) -> List a -> Maybe a
best score =
    List.sortBy score >> List.reverse >> List.head
