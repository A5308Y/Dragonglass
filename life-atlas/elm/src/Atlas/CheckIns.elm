module Atlas.CheckIns exposing
    ( CheckIn
    , DayMeans
    , Input
    , dayMeans
    , dayOf
    , inputDecoder
    , parse
    , properties
    )

{-| Check-ins from Dragonglass's "What to do next?" (`GTD/check-ins.json`): how
someone felt at a moment, on 1–5 scales. Life Atlas only reads the file; Dragonglass
writes it.

The file follows the tags file's convention: `{ "schema": 1, "entries": [...] }`, each
entry with an `updatedAt`, deleted ones kept as tombstones (`deleted: true`). Entries
that don't read are skipped rather than failing the whole file.

Like meals, a check-in before 4:00 belongs to the evening before.

-}

import Atlas.Day as Day exposing (Day)
import Atlas.Zone as Zone exposing (Zone)
import Json.Decode as D
import Json.Encode as E


type alias CheckIn =
    { time : Int
    , energy : Int
    , tiredness : Int
    , mood : Int
    , stress : Int

    -- "15m", "1h", "2h" or "open": time until the next commitment.
    , available : String
    , hungry : Bool
    , thirsty : Bool
    , restless : Bool
    , note : String

    -- The title of what was chosen next, if anything.
    , chosen : Maybe String
    }


type alias Input =
    { checkIns : List CheckIn
    , zone : Zone
    }


{-| `{ text, zone }`: the file as it is, and the time zone's eras around the days asked about.
-}
inputDecoder : D.Decoder Input
inputDecoder =
    D.map2 (\text zone -> { checkIns = parse text, zone = zone })
        (D.field "text" D.string)
        (D.field "zone" Zone.decoder)


{-| Live check-ins, oldest first. A file that isn't JSON gives none.
-}
parse : String -> List CheckIn
parse text =
    D.decodeString (D.field "entries" (D.list (D.maybe entryDecoder))) text
        |> Result.withDefault []
        |> List.filterMap identity
        |> List.filterMap identity
        |> List.sortBy .time


{-| `Nothing` for a tombstone; fails (and is skipped) for an entry that doesn't read.
-}
entryDecoder : D.Decoder (Maybe CheckIn)
entryDecoder =
    D.oneOf [ D.field "deleted" D.bool, D.succeed False ]
        |> D.andThen
            (\deleted ->
                if deleted then
                    D.succeed Nothing

                else
                    D.map Just checkInDecoder
            )


checkInDecoder : D.Decoder CheckIn
checkInDecoder =
    D.field "at" D.string
        |> D.andThen
            (\at ->
                case Zone.isoToMillis at of
                    Just time ->
                        D.succeed (CheckIn time)
                            |> andMap (D.field "energy" scale)
                            |> andMap (D.field "tiredness" scale)
                            |> andMap (D.field "mood" scale)
                            |> andMap (D.field "stress" scale)
                            |> andMap (optional "available" D.string "")
                            |> andMap (optional "hungry" D.bool False)
                            |> andMap (optional "thirsty" D.bool False)
                            |> andMap (optional "restless" D.bool False)
                            |> andMap (optional "note" D.string "")
                            |> andMap (optional "chosen" (D.nullable (D.field "title" D.string)) Nothing)

                    Nothing ->
                        D.fail ("Not a time: " ++ at)
            )


scale : D.Decoder Int
scale =
    D.int
        |> D.andThen
            (\n ->
                if n >= 1 && n <= 5 then
                    D.succeed n

                else
                    D.fail "Off the 1–5 scale"
            )


optional : String -> D.Decoder a -> a -> D.Decoder a
optional field decoder fallback =
    D.oneOf [ D.field field decoder, D.succeed fallback ]


andMap : D.Decoder a -> D.Decoder (a -> b) -> D.Decoder b
andMap =
    D.map2 (|>)


{-| The day a check-in counts for: its local day, or the day before until 4:00.
-}
dayOf : Zone -> Int -> Day
dayOf zone time =
    let
        local =
            Zone.toLocal zone time
    in
    if local.minutes < 4 * 60 then
        Day.add -1 local.day

    else
        local.day


type alias DayMeans =
    { count : Int
    , energy : Float
    , tiredness : Float
    , mood : Float
    , stress : Float
    }


{-| The day's averages, to one decimal; `Nothing` on a day without check-ins.
-}
dayMeans : Input -> Day -> Maybe DayMeans
dayMeans input day =
    let
        onDay =
            List.filter (\c -> dayOf input.zone c.time == day) input.checkIns

        count =
            List.length onDay

        mean field =
            toFloat (round (toFloat (List.sum (List.map field onDay)) / toFloat count * 10)) / 10
    in
    if count == 0 then
        Nothing

    else
        Just
            { count = count
            , energy = mean .energy
            , tiredness = mean .tiredness
            , mood = mean .mood
            , stress = mean .stress
            }


{-| The daily-note properties: the day's averages, or `Nothing` (removed) without check-ins.
-}
properties : Maybe DayMeans -> List ( String, Maybe E.Value )
properties means =
    let
        value field =
            Maybe.map (field >> E.float) means
    in
    [ ( "atlas_energy", value .energy )
    , ( "atlas_tiredness", value .tiredness )
    , ( "atlas_mood", value .mood )
    , ( "atlas_stress", value .stress )
    ]
