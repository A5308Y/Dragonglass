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
import Oura.Zone as Zone exposing (Zone)


type Kind
    = Arrive
    | Leave


type alias Event =
    { time : Int, kind : Kind }


{-| Events in time order. Lines that aren't events (blank, edited by hand,
another place) are skipped.
-}
parse : String -> List Event
parse text =
    String.lines text
        |> List.filterMap
            (\line ->
                case String.words (String.toLower line) of
                    [ time, action, "home" ] ->
                        Maybe.map2 Event
                            (Zone.isoToMillis (String.toUpper time))
                            (case action of
                                "arrive" ->
                                    Just Arrive

                                "leave" ->
                                    Just Leave

                                _ ->
                                    Nothing
                            )

                    _ ->
                        Nothing
            )
        |> List.sortBy .time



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


exposure : Settings -> List Event -> Day -> Maybe Exposure
exposure settings events day =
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
            }

    else
        Nothing



-- INPUT


{-| What the host sends: the log's text, home coordinates (for daylight, if
set), the time zone over the period of interest, and the current time.
-}
type alias Input =
    { settings : Settings, events : List Event }


inputDecoder : D.Decoder Input
inputDecoder =
    D.map2 Input
        settingsDecoder
        (D.field "log" D.string |> D.map parse)



-- CONDITIONS


{-| Yes/no facts per day for the tag report, on days where the location is
known. The daylight ones need the home coordinates.
-}
conditions : Input -> List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions input days =
    let
        exposures =
            List.filterMap (\day -> exposure input.settings input.events day |> Maybe.map (Tuple.pair (Day.toInt day))) days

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
    in
    if input.settings.home == Nothing then
        always_

    else
        always_ ++ withDaylight
