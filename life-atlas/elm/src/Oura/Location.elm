module Oura.Location exposing
    ( Event
    , Exposure
    , Input
    , Kind(..)
    , Place(..)
    , Settings
    , Span
    , conditions
    , daylightOn
    , exposure
    , inputDecoder
    , parse
    , parseLog
    , placeLabel
    , settingsDecoder
    , spans
    )

{-| Home vs. outside, from the arrive/leave log the iPhone writes
(Oura/location.log), and how much of the outside time was in daylight.

Each line is `<ISO 8601 time> arrive home` or `<ISO 8601 time> leave home`.

-}

import Dict exposing (Dict)
import Json.Decode as D
import Oura.Day as Day exposing (Day)
import Oura.Sun as Sun exposing (Coordinates)
import Oura.Timeline exposing (Interval)
import Oura.Weather as Weather
import Oura.Zone as Zone exposing (Zone)


type Kind
    = Arrive
    | Leave


type alias Event =
    { time : Int, kind : Kind }


{-| Events in time order, with the lines that couldn't be read (blank lines
aside), so the timeline can say what went wrong.

Lenient about the format Shortcuts produces: the time before or after the
action, "left"/"arrived" as well as "leave"/"arrive", "home" optional, a space
instead of the "T", no seconds, and a missing UTC offset (then the time is
local).

-}
parseLog : Zone -> String -> { events : List Event, skipped : List String }
parseLog zone text =
    let
        lines =
            text
                |> String.replace "\u{FEFF}" ""
                |> String.lines
                |> List.map String.trim
                |> List.filter (not << String.isEmpty)

        results =
            List.map (\line -> ( line, parseLine zone line )) lines
    in
    { events = results |> List.filterMap Tuple.second |> List.sortBy .time
    , skipped =
        results
            |> List.filterMap
                (\( line, event ) ->
                    if event == Nothing then
                        Just line

                    else
                        Nothing
                )
    }


parse : Zone -> String -> List Event
parse zone =
    parseLog zone >> .events


{-| The action word ("leave", "arrive", …) and an optional "home" may come
before or after the time: both `<time> leave home` and `leave home <time>` work.
-}
parseLine : Zone -> String -> Maybe Event
parseLine zone line =
    let
        words =
            String.words line

        kindOf word =
            case String.toLower word of
                "leave" ->
                    Just Leave

                "left" ->
                    Just Leave

                "arrive" ->
                    Just Arrive

                "arrived" ->
                    Just Arrive

                _ ->
                    Nothing

        kinds =
            List.filterMap kindOf words

        timeWords =
            List.filter (\w -> kindOf w == Nothing && String.toLower w /= "home") words

        mentionsOtherPlace =
            -- Anything besides the time, the action and "home", e.g. "leave work".
            List.any (\w -> not (String.any Char.isDigit w)) timeWords
    in
    case kinds of
        [ kind ] ->
            if mentionsOtherPlace then
                Nothing

            else
                timestamp zone (String.join " " timeWords) |> Maybe.map (\ms -> { time = ms, kind = kind })

        _ ->
            Nothing


{-| "2026-10-04T08:12:31+02:00", "2026-10-04 08:12 +0200", "2026-10-04T08:12Z",
"2026-10-04 08:12:31" (local) → epoch ms.
-}
timestamp : Zone -> String -> Maybe Int
timestamp zone raw =
    let
        s =
            String.toUpper (String.trim raw)

        date =
            Day.fromString (String.left 10 s)

        separatorOk =
            String.slice 10 11 s == "T" || String.slice 10 11 s == " "

        rest =
            String.dropLeft 11 s

        -- The clock runs up to the first offset sign, "Z" or space.
        clockEnd =
            String.toList rest
                |> List.indexedMap Tuple.pair
                |> List.filter (\( i, c ) -> i >= 5 && List.member c [ '+', '-', 'Z', ' ' ])
                |> List.head
                |> Maybe.map Tuple.first
                |> Maybe.withDefault (String.length rest)

        clockMinutes =
            case String.split ":" (String.left clockEnd rest) of
                h :: m :: secondsAndFraction ->
                    let
                        seconds =
                            case secondsAndFraction of
                                [ sec ] ->
                                    String.toFloat sec

                                [] ->
                                    Just 0

                                _ ->
                                    Nothing
                    in
                    Maybe.map3 (\hh mm ss -> ( hh * 60 + mm, round (ss * 1000) ))
                        (String.toInt h |> Maybe.andThen (bounded 0 23))
                        (String.toInt m |> Maybe.andThen (bounded 0 59))
                        seconds

                _ ->
                    Nothing

        zonePart =
            String.trim (String.dropLeft clockEnd rest)

        offset =
            if zonePart == "" then
                Just Nothing

            else if zonePart == "Z" then
                Just (Just 0)

            else
                let
                    sign =
                        if String.startsWith "-" zonePart then
                            -1

                        else
                            1

                    digits =
                        String.dropLeft 1 zonePart |> String.replace ":" ""
                in
                if not (String.startsWith "+" zonePart || String.startsWith "-" zonePart) then
                    Nothing

                else
                    case String.length digits of
                        2 ->
                            String.toInt digits |> Maybe.map (\h -> Just (sign * h * 60))

                        4 ->
                            Maybe.map2 (\h m -> Just (sign * (h * 60 + m))) (String.toInt (String.left 2 digits)) (String.toInt (String.right 2 digits))

                        _ ->
                            Nothing
    in
    if not separatorOk then
        Nothing

    else
        Maybe.map3
            (\d ( minutes, millis ) off ->
                case off of
                    Just o ->
                        Day.toInt d * 86400000 + (minutes - o) * 60000 + millis

                    Nothing ->
                        Zone.fromLocal zone d minutes + millis
            )
            date
            clockMinutes
            offset


bounded : Int -> Int -> Int -> Maybe Int
bounded lo hi n =
    if n >= lo && n <= hi then
        Just n

    else
        Nothing



-- SPANS


type Place
    = Home
    | Outside
    | Unknown


placeLabel : Place -> String
placeLabel place =
    case place of
        Home ->
            "Home"

        Outside ->
            "Outside"

        Unknown ->
            "Unknown"


type alias Span =
    { start : Int, end : Int, place : Place }


{-| Where you were across `window`, up to `now`. After an arrival you are home
and after leaving you are outside, until the next event. Two arrivals or two
departures in a row mean an event was missed (phone off, geofence glitch), so
that stretch is unknown rather than guessed. Before the first event it is
unknown too. Neighbouring spans of the same place are merged.
-}
spans : Int -> Interval -> List Event -> List Span
spans now window events =
    let
        end =
            min window.end now

        stateAfter event next =
            case ( event.kind, Maybe.map .kind next ) of
                ( Arrive, Just Arrive ) ->
                    Unknown

                ( Leave, Just Leave ) ->
                    Unknown

                ( Arrive, _ ) ->
                    Home

                ( Leave, _ ) ->
                    Outside

        raw =
            case events of
                first :: _ ->
                    { start = window.start, end = first.time, place = Unknown }
                        :: List.map2
                            (\event next ->
                                { start = event.time
                                , end = Maybe.map .time next |> Maybe.withDefault end
                                , place = stateAfter event next
                                }
                            )
                            events
                            (List.map Just (List.drop 1 events) ++ [ Nothing ])

                [] ->
                    [ { start = window.start, end = end, place = Unknown } ]
    in
    raw
        |> List.map (\s -> { s | start = max s.start window.start, end = min s.end end })
        |> List.filter (\s -> s.end > s.start)
        |> mergeSame


mergeSame : List Span -> List Span
mergeSame list =
    List.foldr
        (\s acc ->
            case acc of
                next :: rest ->
                    if next.place == s.place && next.start == s.end then
                        { s | end = next.end } :: rest

                    else
                        s :: acc

                [] ->
                    [ s ]
        )
        []
        list



-- EXPOSURE


type alias Settings =
    { home : Maybe Coordinates, zone : Zone, now : Int }


settingsDecoder : D.Decoder Settings
settingsDecoder =
    D.map3 Settings
        (D.field "home" (D.nullable Sun.coordinatesDecoder))
        (D.field "zone" Zone.decoder)
        (D.field "now" D.int)


{-| A day's time outside, in minutes. The daylight values need the home
coordinates. A day only has an exposure if where you were is known for all of
it (up to now, for today).
-}
type alias Exposure =
    { outside : Int
    , daylightOutside : Maybe Int

    -- Local minutes after midnight of the first daylight outside.
    , firstDaylightOutside : Maybe Int

    -- Estimated light from time outside, in kilolux-hours (see Oura.Weather).
    , outdoorLight : Maybe Float
    }


{-| Daylight on a local day, as an interval.
-}
daylightOn : Coordinates -> Zone -> Day -> Interval
daylightOn home zone day =
    case Sun.daylight home day of
        Sun.SunUp { rise, set } ->
            { start = rise, end = set }

        Sun.PolarDay ->
            localDay zone day

        Sun.PolarNight ->
            { start = 0, end = 0 }


localDay : Zone -> Day -> Interval
localDay zone day =
    { start = Zone.fromLocal zone day 0, end = Zone.fromLocal zone (Day.add 1 day) 0 }


exposure : Settings -> List Event -> List Weather.Hour -> Day -> Maybe Exposure
exposure settings events weather day =
    let
        whole =
            localDay settings.zone day

        daySpans =
            spans settings.now whole events

        outsideSpans =
            List.filter (\s -> s.place == Outside) daySpans

        minutesWithin interval =
            outsideSpans
                |> List.map (\s -> max 0 (min s.end interval.end - max s.start interval.start))
                |> List.sum
                |> (\ms -> round (toFloat ms / 60000))

        light =
            Maybe.map (\home -> daylightOn home settings.zone day) settings.home

        firstLight interval =
            outsideSpans
                |> List.filter (\s -> s.end > interval.start && s.start < interval.end)
                |> List.head
                |> Maybe.map (\s -> (Zone.toLocal settings.zone (max s.start interval.start)).minutes)

        known =
            whole.start < settings.now && not (List.any (\s -> s.place == Unknown) daySpans)
    in
    if known then
        Just
            { outside = minutesWithin whole
            , daylightOutside = Maybe.map minutesWithin light
            , firstDaylightOutside = Maybe.andThen firstLight light
            , outdoorLight =
                if List.isEmpty weather then
                    Nothing

                else
                    Weather.lightDose (Weather.hoursIn whole weather) (List.map (\s -> { start = s.start, end = s.end }) outsideSpans)
            }

    else
        Nothing



-- INPUT


{-| What the host sends: the log's text, home coordinates (for daylight, if
set), the time zone over the period of interest, and the current time.
-}
type alias Input =
    { settings : Settings
    , events : List Event

    -- Lines that couldn't be read, for the timeline to point out.
    , skipped : List String

    -- Hourly weather at home; empty without home coordinates or before a sync.
    , weather : List Weather.Hour
    }


inputDecoder : D.Decoder Input
inputDecoder =
    settingsDecoder
        |> D.andThen
            (\settings ->
                D.map2 (\parsed weather -> Input settings parsed.events parsed.skipped weather)
                    (D.field "log" D.string |> D.map (parseLog settings.zone))
                    (D.oneOf [ D.field "weather" Weather.filesDecoder, D.succeed [] ])
            )



-- CONDITIONS


{-| Yes/no facts per day for the tag report, on days where the location is
known. The daylight ones need the home coordinates.
-}
conditions : Input -> List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions input days =
    let
        exposures =
            List.filterMap (\day -> exposure input.settings input.events input.weather day |> Maybe.map (Tuple.pair (Day.toInt day))) days

        condition name description test =
            { name = name
            , description = description
            , days = exposures |> List.filterMap (\( d, e ) -> test e |> Maybe.map (Tuple.pair d)) |> Dict.fromList
            }

        always_ =
            [ condition "outside 2h+ (location)" "away from home for at least two hours" (\e -> Just (e.outside >= 120)) ]

        withDaylight =
            [ condition "daylight outside 1h+ (location)"
                "away from home for at least an hour between sunrise and sunset"
                (\e -> Maybe.map (\m -> m >= 60) e.daylightOutside)
            , condition "morning daylight outside (location)"
                "away from home in daylight before 10:00"
                (\e -> e.daylightOutside |> Maybe.map (\_ -> Maybe.withDefault False (Maybe.map (\m -> m < 600) e.firstDaylightOutside)))
            ]

        lights =
            exposures |> List.filterMap (Tuple.second >> .outdoorLight) |> List.sort

        -- Above or below your own median, so it adapts to season and habits.
        withLight =
            case median lights of
                Just m ->
                    [ condition "outdoor light above median (location + weather)"
                        ("estimated light from time outside above your median of " ++ String.fromFloat (toFloat (round (m * 10)) / 10) ++ " klx·h")
                        (\e -> Maybe.map (\l -> l > m) e.outdoorLight)
                    ]

                Nothing ->
                    []
    in
    if input.settings.home == Nothing then
        always_

    else
        always_ ++ withDaylight ++ withLight


median : List Float -> Maybe Float
median sorted =
    let
        n =
            List.length sorted
    in
    if n < 2 then
        Nothing

    else if modBy 2 n == 1 then
        List.head (List.drop (n // 2) sorted)

    else
        Maybe.map2 (\a b -> (a + b) / 2) (List.head (List.drop (n // 2 - 1) sorted)) (List.head (List.drop (n // 2) sorted))
