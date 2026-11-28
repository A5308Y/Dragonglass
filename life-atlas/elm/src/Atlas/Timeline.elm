module Atlas.Timeline exposing
    ( HourRow
    , Interval
    , Placed
    , Point
    , Stage(..)
    , StageSegment
    , bpmScale
    , dayWindow
    , heartRate
    , hourRows
    , hourTicks
    , hypnogram
    , nearest
    , lanes
    , placeTags
    , runs
    , selectionToDraft
    , sleepsIn
    , smooth
    , stageLabel
    , stages
    )

{-| Geometry for the day timeline, in epoch ms. It shows the evening before
the day, the night, and the day itself, in local time.

Epoch ms exceed 32 bits, so nothing here uses `//` on them.

-}

import Array
import Json.Decode as D
import Atlas.Day as Day exposing (Day)
import Atlas.Store exposing (Record)
import Atlas.Tags as Tags exposing (Tag)
import Atlas.Zone as Zone exposing (Zone)


type alias Interval =
    { start : Int, end : Int }


{-| From 18:00 the evening before until midnight at the end of the day.
-}
dayWindow : Zone -> Day -> Interval
dayWindow zone day =
    { start = Zone.fromLocal zone (Day.add -1 day) (18 * 60)
    , end = Zone.fromLocal zone (Day.add 1 day) 0
    }



-- SLEEP STAGES


type Stage
    = Awake
    | Rem
    | Light
    | Deep


{-| Top to bottom, as rows of the hypnogram.
-}
stages : List Stage
stages =
    [ Awake, Rem, Light, Deep ]


stageLabel : Stage -> String
stageLabel stage =
    case stage of
        Awake ->
            "Awake"

        Rem ->
            "REM"

        Light ->
            "Light"

        Deep ->
            "Deep"


type alias StageSegment =
    { start : Int, end : Int, stage : Stage }


{-| Oura's 5-minute hypnogram ("4422333…" from bedtime\_start), merged into runs.
-}
hypnogram : Record -> List StageSegment
hypnogram sleep =
    let
        step =
            5 * 60000

        stageOf c =
            case c of
                '1' ->
                    Just Deep

                '2' ->
                    Just Light

                '3' ->
                    Just Rem

                '4' ->
                    Just Awake

                _ ->
                    Nothing
    in
    case ( field "sleep_phase_5_min" sleep, field "bedtime_start" sleep |> Maybe.andThen Zone.isoToMillis ) of
        ( Just phases, Just start ) ->
            String.toList phases
                |> List.indexedMap (\i c -> ( start + i * step, stageOf c ))
                |> List.foldl
                    (\( from, stage ) acc ->
                        case ( stage, acc ) of
                            ( Nothing, _ ) ->
                                acc

                            ( Just s, last :: rest ) ->
                                if last.stage == s && last.end == from then
                                    { last | end = from + step } :: rest

                                else
                                    { start = from, end = from + step, stage = s } :: acc

                            ( Just s, [] ) ->
                                [ { start = from, end = from + step, stage = s } ]
                    )
                    []
                |> List.reverse

        _ ->
            []


{-| Sleep periods overlapping the window, ignoring Oura's deleted ones.
-}
sleepsIn : Interval -> List Record -> List Record
sleepsIn window =
    List.filter
        (\s ->
            field "type" s
                /= Just "deleted"
                && (case ( field "bedtime_start" s |> Maybe.andThen Zone.isoToMillis, field "bedtime_end" s |> Maybe.andThen Zone.isoToMillis ) of
                        ( Just start, Just end ) ->
                            start < window.end && end > window.start

                        _ ->
                            False
                   )
        )



-- HEART RATE


type alias Point =
    { time : Int, bpm : Int }


heartRate : Interval -> List Record -> List Point
heartRate window samples =
    samples
        |> List.filterMap
            (\s ->
                Maybe.map2 Point
                    (field "timestamp" s |> Maybe.andThen Zone.isoToMillis)
                    (D.decodeValue (D.field "bpm" D.int) s |> Result.toMaybe)
            )
        |> List.filter (\p -> p.time >= window.start && p.time < window.end)
        |> List.sortBy .time


{-| Split where the ring wasn't worn, so a gap isn't drawn as a slope between
two distant samples.
-}
runs : List Point -> List (List Point)
runs points =
    let
        maxGap =
            20 * 60000
    in
    points
        |> List.foldl
            (\p acc ->
                case acc of
                    (last :: run) :: rest ->
                        if p.time - last.time <= maxGap then
                            (p :: last :: run) :: rest

                        else
                            [ p ] :: acc

                    _ ->
                        [ p ] :: acc
            )
            []
        |> List.map List.reverse
        |> List.reverse


{-| A centered moving average over `windowMinutes`, for drawing. Each run is
smoothed on its own, so the average never bridges a gap; near a run's ends it
averages over the part of the window that has samples.
-}
smooth : Int -> List Point -> List (List { time : Int, bpm : Float })
smooth windowMinutes points =
    List.map (smoothRun (windowMinutes * 60000 // 2)) (runs points)


smoothRun : Int -> List Point -> List { time : Int, bpm : Float }
smoothRun half run =
    let
        times =
            Array.fromList (List.map .time run)

        -- prefix[i] is the sum of the first i readings.
        prefix =
            Array.fromList (List.reverse (List.foldl (\p acc -> (Maybe.withDefault 0 (List.head acc) + toFloat p.bpm) :: acc) [ 0 ] run))

        n =
            Array.length times

        timeAt i =
            Array.get i times |> Maybe.withDefault 0

        sumTo i =
            Array.get i prefix |> Maybe.withDefault 0

        advance cond j =
            if cond j then
                advance cond (j + 1)

            else
                j

        -- `lo` and `hi` only move forward, so this is linear in the run's length.
        go i lo hi acc =
            if i >= n then
                List.reverse acc

            else
                let
                    t =
                        timeAt i

                    from =
                        advance (\j -> timeAt j < t - half) lo

                    to =
                        advance (\j -> j < n && timeAt j <= t + half) hi
                in
                go (i + 1) from to ({ time = t, bpm = (sumTo to - sumTo from) / toFloat (to - from) } :: acc)
    in
    go 0 0 0 []


{-| The sample closest to `time`, if one is within ten minutes.
-}
nearest : List Point -> Int -> Maybe Point
nearest points time =
    points
        |> List.foldl
            (\p best ->
                case best of
                    Just b ->
                        if abs (p.time - time) < abs (b.time - time) then
                            Just p

                        else
                            best

                    Nothing ->
                        Just p
            )
            Nothing
        |> Maybe.andThen
            (\p ->
                if abs (p.time - time) <= 10 * 60000 then
                    Just p

                else
                    Nothing
            )



-- TAGS


type alias Placed =
    { tag : Tag
    , start : Int

    -- Nothing: a point in time.
    , end : Maybe Int
    , lane : Int
    }


{-| Timed tags in the window, in lanes so neither bars nor labels overlap.
`labelRoom` is how much time a tag's label covers at the current zoom.
-}
placeTags : Zone -> Interval -> (Tag -> Int) -> List Tag -> List Placed
placeTags zone window labelRoom tags =
    let
        timed =
            Tags.live tags
                |> List.filterMap
                    (\tag ->
                        tag.span.start
                            |> Maybe.map
                                (\s ->
                                    let
                                        start =
                                            Zone.fromLocal zone tag.day (Tags.clockMinutes s)

                                        end =
                                            tag.span.end
                                                |> Maybe.map
                                                    (\e ->
                                                        if Tags.clockMinutes e <= Tags.clockMinutes s then
                                                            Zone.fromLocal zone (Day.add 1 tag.day) (Tags.clockMinutes e)

                                                        else
                                                            Zone.fromLocal zone tag.day (Tags.clockMinutes e)
                                                    )
                                    in
                                    ( tag, start, end )
                                )
                    )
                |> List.filter (\( _, start, end ) -> Maybe.withDefault start end > window.start && start < window.end)
                |> List.sortBy (\( tag, start, _ ) -> ( start, tag.id ))

        footprint ( tag, start, end ) =
            let
                barEnd =
                    Maybe.withDefault start end
            in
            -- A label that doesn't fit inside the bar is drawn after it, so its
            -- lane stays taken until the label ends, not just the bar.
            if barEnd - start >= labelRoom tag then
                barEnd

            else
                barEnd + labelRoom tag
    in
    lanes (\( _, start, _ ) -> start) footprint timed
        |> List.map (\( ( tag, start, end ), lane ) -> { tag = tag, start = start, end = end, lane = lane })


{-| Each item in the first lane that is free at its start; an item keeps its
lane until its `footprint` (epoch ms) ends. Items come sorted by start.
-}
lanes : (a -> Int) -> (a -> Int) -> List a -> List ( a, Int )
lanes start footprint items =
    let
        place item ( laneEnds, placed ) =
            let
                free =
                    laneEnds |> List.indexedMap Tuple.pair |> List.filter (\( _, e ) -> e <= start item) |> List.head |> Maybe.map Tuple.first

                lane =
                    Maybe.withDefault (List.length laneEnds) free

                updated =
                    if lane == List.length laneEnds then
                        laneEnds ++ [ footprint item ]

                    else
                        List.indexedMap
                            (\i e ->
                                if i == lane then
                                    footprint item

                                else
                                    e
                            )
                            laneEnds
            in
            ( updated, ( item, lane ) :: placed )
    in
    List.foldl place ( [], [] ) items |> Tuple.second |> List.reverse


{-| A dragged selection as a tag draft: the start's local day and an
"HH:MM-HH:MM" span, on 5-minute steps, at most a day long.
-}
selectionToDraft : Zone -> Int -> Int -> { day : Day, time : String }
selectionToDraft zone a b =
    let
        step =
            toFloat (5 * 60000)

        snap ms =
            round (toFloat ms / step) * 5 * 60000

        start =
            snap (min a b)

        end =
            min (snap (max a b)) (start + 24 * 3600000 - 5 * 60000)

        clock ms =
            Tags.clockToString (Tags.clockFromMinutes (Zone.toLocal zone ms).minutes)
    in
    { day = (Zone.toLocal zone start).day
    , time =
        if end > start then
            clock start ++ "-" ++ clock end

        else
            clock start
    }


{-| Full local hours divisible by `every` within the window, with their label.
-}
hourTicks : Zone -> Interval -> Int -> List ( Int, String )
hourTicks zone window every =
    let
        first =
            Zone.toLocal zone window.start

        go day hour acc =
            let
                ms =
                    Zone.fromLocal zone day (hour * 60)

                ( nextDay, nextHour ) =
                    if hour == 23 then
                        ( Day.add 1 day, 0 )

                    else
                        ( day, hour + 1 )
            in
            if ms > window.end then
                List.reverse acc

            else if ms >= window.start && modBy every hour == 0 then
                go nextDay nextHour (( ms, Tags.clockToString (Tags.clockFromMinutes (hour * 60)) ) :: acc)

            else
                go nextDay nextHour acc
    in
    go first.day (first.minutes // 60) []


{-| Clean y-axis bounds for heart rate: multiples of 10 around the data.
-}
bpmScale : List Point -> { min : Int, max : Int, ticks : List Int }
bpmScale points =
    case ( List.minimum (List.map .bpm points), List.maximum (List.map .bpm points) ) of
        ( Just lo, Just hi ) ->
            let
                low =
                    floor (toFloat lo / 10) * 10

                high =
                    max (ceiling (toFloat hi / 10) * 10) (low + 20)

                step =
                    if high - low > 80 then
                        40

                    else if high - low > 40 then
                        20

                    else
                        10

                firstTick =
                    ceiling (toFloat low / toFloat step) * step
            in
            { min = low, max = high, ticks = List.range 0 ((high - firstTick) // step) |> List.map (\i -> firstTick + i * step) }

        _ ->
            { min = 40, max = 100, ticks = [ 40, 60, 80, 100 ] }



-- TABLE


type alias HourRow =
    { start : Int
    , avgHr : Maybe Int
    , minHr : Maybe Int
    , maxHr : Maybe Int
    , stageMinutes : List ( Stage, Int )
    , tagTypes : List String
    , outsideMinutes : Int
    }


{-| Everything in the chart as numbers per hour, for every hour of the window.
-}
hourRows : Interval -> List Point -> List StageSegment -> List Placed -> List Interval -> List HourRow
hourRows window points segments placed outside =
    let
        hour =
            3600000

        count =
            ceiling (toFloat (window.end - window.start) / toFloat hour)

        row i =
            let
                from =
                    window.start + i * hour

                to =
                    from + hour

                bpm =
                    points |> List.filter (\p -> p.time >= from && p.time < to) |> List.map .bpm

                minutesIn stage =
                    segments
                        |> List.filter (\s -> s.stage == stage)
                        |> List.map (\s -> max 0 (min s.end to - max s.start from))
                        |> List.sum
                        |> (\ms -> round (toFloat ms / 60000))

                stageMinutes =
                    stages |> List.map (\s -> ( s, minutesIn s )) |> List.filter (\( _, m ) -> m > 0)

                tagTypes =
                    placed
                        |> List.filter (\p -> p.start < to && Maybe.withDefault (p.start + 1) p.end > from)
                        |> List.map (.tag >> .tagType)
                        |> unique
            in
            { start = from
            , avgHr =
                if List.isEmpty bpm then
                    Nothing

                else
                    Just (round (toFloat (List.sum bpm) / toFloat (List.length bpm)))
            , minHr = List.minimum bpm
            , maxHr = List.maximum bpm
            , stageMinutes = stageMinutes
            , tagTypes = tagTypes
            , outsideMinutes =
                outside
                    |> List.map (\s -> max 0 (min s.end to - max s.start from))
                    |> List.sum
                    |> (\ms -> round (toFloat ms / 60000))
            }
    in
    List.range 0 (count - 1)
        |> List.map row


unique : List String -> List String
unique =
    List.foldr
        (\x acc ->
            if List.member x acc then
                acc

            else
                x :: acc
        )
        []


field : String -> Record -> Maybe String
field name =
    D.decodeValue (D.field name D.string) >> Result.toMaybe
