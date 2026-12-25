module Atlas.Activity exposing (Level(..), Slot, conditions, levelLabel, meanMet, slotAt, slots)

{-| Movement through the day, from Oura's daily\_activity records, separate
from heart rate:

  - `met`: metabolic equivalent per minute (1 = sitting still);
  - `class_5_min`: one activity class per 5 minutes.

Both start at the activity day's beginning, 4:00 local time, given in the
record's `timestamp`.

-}

import Atlas.Day as Day exposing (Day)
import Atlas.Numbers exposing (median)
import Atlas.Store exposing (Record)
import Atlas.Zone as Zone
import Dict exposing (Dict)
import Json.Decode as D


type Level
    = NonWear
    | Rest
    | Inactive
    | Low
    | Medium
    | High


levelLabel : Level -> String
levelLabel level =
    case level of
        NonWear ->
            "Not worn"

        Rest ->
            "Rest"

        Inactive ->
            "Inactive"

        Low ->
            "Low activity"

        Medium ->
            "Medium activity"

        High ->
            "High activity"


{-| Five minutes from `start` (epoch ms), with the mean MET over them.
-}
type alias Slot =
    { start : Int
    , met : Maybe Float
    , level : Maybe Level
    }


slotMs : Int
slotMs =
    5 * 60000


{-| The 5-minute slots of one daily\_activity record.
-}
slots : Record -> List Slot
slots record =
    let
        field name decoder =
            D.decodeValue (D.field name decoder) record |> Result.toMaybe

        start =
            field "timestamp" D.string
                |> Maybe.andThen Zone.isoToMillis

        classes =
            field "class_5_min" D.string |> Maybe.withDefault "" |> String.toList |> List.map levelOf

        mets =
            field "met" (D.map2 Tuple.pair (D.field "interval" D.float) (D.field "items" (D.list D.float)))
                |> Maybe.map (\( interval, items ) -> perSlot (round interval) items)
                |> Maybe.withDefault []

        count =
            max (List.length classes) (List.length mets)
    in
    case start of
        Just from ->
            List.map3 (\i level met -> { start = from + i * slotMs, met = met, level = level })
                (List.range 0 (count - 1))
                (classes ++ List.repeat count Nothing)
                (mets ++ List.repeat count Nothing)

        Nothing ->
            []


levelOf : Char -> Maybe Level
levelOf c =
    case c of
        '0' ->
            Just NonWear

        '1' ->
            Just Rest

        '2' ->
            Just Inactive

        '3' ->
            Just Low

        '4' ->
            Just Medium

        '5' ->
            Just High

        _ ->
            Nothing


{-| MET items at `interval` seconds each, averaged into 5-minute slots.
-}
perSlot : Int -> List Float -> List (Maybe Float)
perSlot interval items =
    let
        size =
            max 1 (300 // max 1 interval)

        go list acc =
            case list of
                [] ->
                    List.reverse acc

                _ ->
                    let
                        group =
                            List.take size list
                    in
                    go (List.drop size list) (meanMet group :: acc)
    in
    go items []


meanMet : List Float -> Maybe Float
meanMet values =
    if List.isEmpty values then
        Nothing

    else
        Just (List.sum values / toFloat (List.length values))


slotAt : List Slot -> Int -> Maybe Slot
slotAt list time =
    list |> List.filter (\s -> s.start <= time && time < s.start + slotMs) |> List.head



-- CONDITIONS


{-| Yes/no facts per day for the tag report, from the daily\_activity records
of the given days:

  - steps above your median day;
  - at least 30 minutes of medium or high activity (Oura's daily totals);
  - at least 15 minutes of medium or high activity after 19:00, from the
    5-minute classes (the activity day starts at 4:00 local time).

-}
conditions : List Record -> List Day -> List { name : String, description : String, days : Dict Int Bool }
conditions records days =
    let
        wanted =
            List.map Day.toInt days |> List.map (\d -> ( d, () )) |> Dict.fromList

        byDay =
            records
                |> List.filterMap
                    (\r ->
                        D.decodeValue (D.field "day" Day.decoder) r
                            |> Result.toMaybe
                            |> Maybe.map (\d -> ( Day.toInt d, r ))
                    )
                |> List.filter (\( d, _ ) -> Dict.member d wanted)

        number name r =
            D.decodeValue (D.field name D.float) r |> Result.toMaybe

        condition name description test =
            { name = name
            , description = description
            , days = byDay |> List.filterMap (\( d, r ) -> test r |> Maybe.map (Tuple.pair d)) |> Dict.fromList
            }

        stepsMedian =
            median (List.filterMap (Tuple.second >> number "steps") byDay)

        activeMinutes r =
            Maybe.map2 (\medium high -> (medium + high) / 60) (number "medium_activity_time" r) (number "high_activity_time" r)

        -- Slot 180 is 19:00: 15 hours after 4:00, twelve slots an hour.
        eveningActiveSlots r =
            D.decodeValue (D.field "class_5_min" D.string) r
                |> Result.toMaybe
                |> Maybe.map (String.dropLeft 180 >> String.filter (\c -> c == '4' || c == '5') >> String.length)
    in
    (case stepsMedian of
        Just m ->
            [ condition "steps above median (activity)"
                ("more steps than your median day of " ++ String.fromInt (round m))
                (number "steps" >> Maybe.map (\s -> s > m))
            ]

        Nothing ->
            []
    )
        ++ [ condition "active 30m+ (activity)"
                "at least 30 minutes of medium or high activity"
                (activeMinutes >> Maybe.map (\m -> m >= 30))
           , condition "evening activity (activity)"
                "at least 15 minutes of medium or high activity after 19:00"
                (eveningActiveSlots >> Maybe.map (\n -> n >= 3))
           ]
