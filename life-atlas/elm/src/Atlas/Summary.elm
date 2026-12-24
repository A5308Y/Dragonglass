module Atlas.Summary exposing
    ( DayData
    , Metric
    , NightMetrics
    , bedtime
    , bedtimeMillis
    , bedtimeMinutes
    , emptyDay
    , hasData
    , index
    , mainSleep
    , metrics
    , nightMetrics
    , properties
    , propertyChanges
    , retiredProperties
    )

{-| Headline numbers per day, from the month files.

Oura files a night under the day you wake up, so the sleep values for day D
describe the night before D, while activity and tags describe D itself.

-}

import Atlas.Day as Day exposing (Day)
import Atlas.Location exposing (Exposure)
import Atlas.Screen as Screen
import Atlas.Sessions as Sessions
import Atlas.Store as Store exposing (Collection(..), MonthFile, Record)
import Atlas.Tags as Tags
import Atlas.Zone as Zone
import Calories.Meals as Meals
import Dict exposing (Dict)
import Json.Decode as D
import Json.Encode as E


type alias DayData =
    { dailySleep : Maybe Record
    , sleeps : List Record
    , readiness : Maybe Record
    , activity : Maybe Record
    , sessions : List Sessions.Session
    }


emptyDay : DayData
emptyDay =
    { dailySleep = Nothing, sleeps = [], readiness = Nothing, activity = Nothing, sessions = [] }


hasData : DayData -> Bool
hasData d =
    d.dailySleep /= Nothing || not (List.isEmpty d.sleeps) || d.readiness /= Nothing || d.activity /= Nothing


{-| Daily records of all files by day (`Day.toInt`).
-}
index : List MonthFile -> Dict Int DayData
index files =
    let
        add collection setter acc =
            files
                |> List.concatMap (Store.records collection)
                |> List.foldl
                    (\record dict ->
                        case Store.dayOf collection record of
                            Just day ->
                                Dict.update (Day.toInt day) (Maybe.withDefault emptyDay >> setter record >> Just) dict

                            Nothing ->
                                dict
                    )
                    acc

        addSessions dict =
            Sessions.fromRecords
                { workouts = List.concatMap (Store.records Store.Workout) files
                , sessions = List.concatMap (Store.records Store.Session) files
                }
                |> List.foldl (\s -> Dict.update (Day.toInt s.day) (Maybe.withDefault emptyDay >> (\d -> { d | sessions = d.sessions ++ [ s ] }) >> Just)) dict
    in
    Dict.empty
        |> add DailySleep (\r d -> { d | dailySleep = Just r })
        |> add Sleep (\r d -> { d | sleeps = d.sleeps ++ [ r ] })
        |> add DailyReadiness (\r d -> { d | readiness = Just r })
        |> add DailyActivity (\r d -> { d | activity = Just r })
        |> addSessions



-- NIGHT


type alias NightMetrics =
    { sleepScore : Maybe Int
    , readiness : Maybe Int
    , hrv : Maybe Int
    , lowestHr : Maybe Int
    , averageHr : Maybe Int
    , totalSleep : Maybe Int -- minutes
    , deepSleep : Maybe Int
    , remSleep : Maybe Int
    , latency : Maybe Int
    , efficiency : Maybe Int -- percent
    }


{-| A night metric for the report. `get` reads it; don't compare metrics with
`==`, compare their `key`.
-}
type alias Metric =
    { key : String, label : String, unit : String, higherIsBetter : Bool, get : NightMetrics -> Maybe Int }


{-| In report order.
-}
metrics : List Metric
metrics =
    [ Metric "sleepScore" "Sleep score" "" True .sleepScore
    , Metric "readiness" "Readiness" "" True .readiness
    , Metric "hrv" "HRV" "ms" True .hrv
    , Metric "lowestHr" "Lowest HR" "bpm" False .lowestHr
    , Metric "averageHr" "Average HR" "bpm" False .averageHr
    , Metric "totalSleep" "Total sleep" "min" True .totalSleep
    , Metric "deepSleep" "Deep sleep" "min" True .deepSleep
    , Metric "remSleep" "REM sleep" "min" True .remSleep
    , Metric "latency" "Latency" "min" False .latency
    , Metric "efficiency" "Efficiency" "%" True .efficiency
    ]


{-| The night's main sleep: Oura's "long\_sleep" if there is one, otherwise the
longest real sleep period. Naps, rest periods and deleted records don't count.
-}
mainSleep : List Record -> Maybe Record
mainSleep sleeps =
    let
        typeOf =
            str "type"

        candidates =
            List.filter (\s -> typeOf s == Just "long_sleep" || typeOf s == Just "sleep") sleeps

        longSleeps =
            List.filter (\s -> typeOf s == Just "long_sleep") candidates

        pool =
            if List.isEmpty longSleeps then
                candidates

            else
                longSleeps
    in
    pool
        |> List.foldl
            (\s best ->
                case best of
                    Just b ->
                        if duration s > duration b then
                            Just s

                        else
                            best

                    Nothing ->
                        Just s
            )
            Nothing


duration : Record -> Float
duration =
    num "total_sleep_duration" >> Maybe.withDefault 0


nightMetrics : DayData -> NightMetrics
nightMetrics data =
    let
        sleep =
            mainSleep data.sleeps

        fromSleep field =
            sleep |> Maybe.andThen (num field) |> Maybe.map round

        minutes field =
            sleep |> Maybe.andThen (num field) |> Maybe.map (\s -> round (s / 60))
    in
    { sleepScore = data.dailySleep |> Maybe.andThen (num "score") |> Maybe.map round
    , readiness = data.readiness |> Maybe.andThen (num "score") |> Maybe.map round
    , hrv = fromSleep "average_hrv"
    , lowestHr = fromSleep "lowest_heart_rate"
    , averageHr = fromSleep "average_heart_rate"
    , totalSleep = minutes "total_sleep_duration"
    , deepSleep = minutes "deep_sleep_duration"
    , remSleep = minutes "rem_sleep_duration"
    , latency = minutes "latency"
    , efficiency = fromSleep "efficiency"
    }


{-| When the main sleep started, in epoch ms.
-}
bedtimeMillis : DayData -> Maybe Int
bedtimeMillis data =
    mainSleep data.sleeps
        |> Maybe.andThen (str "bedtime_start")
        |> Maybe.andThen Zone.isoToMillis


{-| "23:41" from "2026-09-30T23:41:12+02:00": the wall-clock time where you slept.
-}
bedtime : DayData -> Maybe String
bedtime data =
    mainSleep data.sleeps
        |> Maybe.andThen (str "bedtime_start")
        |> Maybe.andThen
            (\s ->
                let
                    clock =
                        String.slice 11 16 s
                in
                if String.length s >= 16 && String.slice 10 11 s == "T" && String.slice 13 14 s == ":" then
                    Just clock

                else
                    Nothing
            )



-- NOTE PROPERTIES


{-| Properties for a day's note. `Nothing` removes the property.
-}
properties : DayData -> List String -> Maybe Exposure -> Maybe Screen.DayStats -> Maybe Meals.DayStats -> List ( String, Maybe E.Value )
properties data tagTypes exposure screen food =
    let
        night =
            nightMetrics data

        int =
            Maybe.map E.int

        tags =
            tagTypes |> List.sort |> dedupe
    in
    [ ( "oura_sleep_score", int night.sleepScore )
    , ( "oura_readiness", int night.readiness )
    , ( "oura_activity", data.activity |> Maybe.andThen (num "score") |> Maybe.map (round >> E.int) )
    , ( "oura_steps", data.activity |> Maybe.andThen (num "steps") |> Maybe.map (round >> E.int) )
    , ( "oura_workout", int (Sessions.minutes Sessions.Workout data.sessions) )
    , ( "oura_meditation", int (Sessions.minutes Sessions.Mindful data.sessions) )
    , ( "oura_hrv", int night.hrv )
    , ( "oura_lowest_hr", int night.lowestHr )
    , ( "oura_sleep_total", int night.totalSleep )
    , ( "oura_sleep_deep", int night.deepSleep )
    , ( "oura_sleep_rem", int night.remSleep )
    , ( "oura_sleep_latency", int night.latency )
    , ( "oura_bedtime", bedtime data |> Maybe.map E.string )
    , ( "atlas_outside", Maybe.map (.outside >> E.int) exposure )
    , ( "atlas_daylight_outside", exposure |> Maybe.andThen .daylightOutside |> Maybe.map E.int )
    , ( "atlas_first_daylight_outside"
      , exposure
            |> Maybe.andThen .firstDaylightOutside
            |> Maybe.map (Tags.clockFromMinutes >> Tags.clockToString >> E.string)
      )
    , ( "atlas_outdoor_light"
      , exposure |> Maybe.andThen .outdoorLight |> Maybe.map (\l -> E.float (toFloat (round (l * 10)) / 10))
      )
    , ( "atlas_screen_mac", screen |> Maybe.andThen .total |> Maybe.map E.int )
    , ( "atlas_screen_after_21", screen |> Maybe.andThen .after21 |> Maybe.map E.int )
    , ( "atlas_screen_before_bed", screen |> Maybe.andThen .beforeBed |> Maybe.map E.int )
    , ( "atlas_kcal", food |> Maybe.andThen .kcal |> Maybe.map (round >> E.int) )
    , ( "atlas_last_meal", food |> Maybe.andThen .lastMeal |> Maybe.map clockValue )
    , ( "atlas_last_caffeine", food |> Maybe.andThen .lastCaffeine |> Maybe.map clockValue )
    , ( "atlas_tags"
      , if List.isEmpty tags then
            Nothing

        else
            Just (E.list E.string tags)
      )
    ]


{-| Names from before the rename to Life Atlas, removed from notes on the next
update; their values now live under `atlas_*`.
-}
retiredProperties : List ( String, Maybe E.Value )
retiredProperties =
    [ "tags", "kcal", "last_meal", "last_caffeine", "screen_mac", "screen_after_21", "screen_before_bed", "outside", "daylight_outside", "first_daylight_outside", "outdoor_light" ]
        |> List.map (\name -> ( "oura_" ++ name, Nothing ))


{-| "00:30" for minute 1470: times past midnight belong to the day before.
-}
clockValue : Int -> E.Value
clockValue =
    Tags.clockFromMinutes >> Tags.clockToString >> E.string


{-| The bedtime of a sleep in minutes after the previous day's midnight, so a
bedtime at 0:40 comes after 23:00: what the evening before is measured against.
-}
bedtimeMinutes : DayData -> Maybe Int
bedtimeMinutes data =
    bedtime data
        |> Maybe.andThen Tags.clockFromString
        |> Maybe.map Tags.clockMinutes
        |> Maybe.map
            (\m ->
                if m < 12 * 60 then
                    m + 24 * 60

                else
                    m
            )


{-| What to change in `current` frontmatter; empty when the note is up to date.
-}
propertyChanges : D.Value -> List ( String, Maybe E.Value ) -> List ( String, Maybe E.Value )
propertyChanges current next =
    List.filter
        (\( key, value ) ->
            let
                existing =
                    D.decodeValue (D.field key D.value) current |> Result.toMaybe
            in
            case ( existing, value ) of
                ( Nothing, Nothing ) ->
                    False

                ( Just old, Just new ) ->
                    E.encode 0 old /= E.encode 0 new

                _ ->
                    True
        )
        next


dedupe : List String -> List String
dedupe list =
    case list of
        a :: b :: rest ->
            if a == b then
                dedupe (b :: rest)

            else
                a :: dedupe (b :: rest)

        _ ->
            list


num : String -> Record -> Maybe Float
num field =
    D.decodeValue (D.field field D.float) >> Result.toMaybe


str : String -> Record -> Maybe String
str field =
    D.decodeValue (D.field field D.string) >> Result.toMaybe
