module Oura.Zone exposing
    ( Zone
    , decoder
    , fromEras
    , fromLocal
    , isoToMillis
    , monthName
    , toLocal
    , utc
    , weekdayName
    )

{-| Local time without `Time.here`, which only knows today's UTC offset.

The host passes the offsets in effect over the period being shown ("eras"),
including DST changes, so conversions are right for any day in it.

-}

import Json.Decode as D
import Oura.Day as Day exposing (Day)


{-| Eras sorted by start: from `start` (epoch ms) on, local time is UTC plus
`offset` minutes.
-}
type Zone
    = Zone Int (List { start : Int, offset : Int })


utc : Zone
utc =
    Zone 0 []


{-| The first era's offset also applies before it.
-}
fromEras : List { start : Int, offset : Int } -> Zone
fromEras eras =
    case List.sortBy .start eras of
        first :: rest ->
            Zone first.offset (first :: rest)

        [] ->
            utc


decoder : D.Decoder Zone
decoder =
    D.list (D.map2 (\s o -> { start = s, offset = o }) (D.field "start" D.int) (D.field "offset" D.int))
        |> D.map fromEras


offsetAt : Zone -> Int -> Int
offsetAt (Zone initial eras) ms =
    List.foldl
        (\era current ->
            if era.start <= ms then
                era.offset

            else
                current
        )
        initial
        eras


msPerDay : Int
msPerDay =
    86400000


{-| The local day and minutes after local midnight.
-}
toLocal : Zone -> Int -> { day : Day, minutes : Int }
toLocal zone ms =
    let
        local =
            ms + offsetAt zone ms * 60000

        dayIndex =
            floorDiv local msPerDay
    in
    { day = Day.fromInt dayIndex, minutes = (local - dayIndex * msPerDay) // 60000 }


{-| Epoch ms of a local wall-clock time. In the hour skipped by a DST change
the result is an hour off, as with JavaScript's Date.
-}
fromLocal : Zone -> Day -> Int -> Int
fromLocal zone day minutes =
    let
        local =
            Day.toInt day * msPerDay + minutes * 60000

        guess =
            local - offsetAt zone local * 60000
    in
    local - offsetAt zone guess * 60000


floorDiv : Int -> Int -> Int
floorDiv a b =
    floor (toFloat a / toFloat b)


{-| "2026-09-30T23:41:12+02:00", "…12.345Z", "…12+0000" → epoch ms.
-}
isoToMillis : String -> Maybe Int
isoToMillis s =
    let
        date =
            Day.fromString (String.left 10 s)

        num from to =
            String.toInt (String.slice from to s)

        rest =
            String.dropLeft 19 s

        -- Skip fractional seconds.
        zonePart =
            if String.startsWith "." rest then
                String.dropLeft 1 rest |> dropDigits

            else
                rest

        offsetMinutes =
            if zonePart == "Z" || zonePart == "" then
                Just 0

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
                if (String.startsWith "+" zonePart || String.startsWith "-" zonePart) && String.length digits == 4 then
                    Maybe.map2 (\h m -> sign * (h * 60 + m)) (String.toInt (String.left 2 digits)) (String.toInt (String.right 2 digits))

                else
                    Nothing
    in
    if String.slice 10 11 s /= "T" then
        Nothing

    else
        Maybe.map5
            (\d h mi sec off -> Day.toInt d * msPerDay + ((h * 60 + mi - off) * 60 + sec) * 1000)
            date
            (num 11 13)
            (num 14 16)
            (num 17 19)
            offsetMinutes


dropDigits : String -> String
dropDigits s =
    case String.uncons s of
        Just ( c, tail ) ->
            if Char.isDigit c then
                dropDigits tail

            else
                s

        Nothing ->
            s


{-| 1970-01-01 was a Thursday.
-}
weekdayName : Day -> String
weekdayName day =
    case modBy 7 (Day.toInt day) of
        0 ->
            "Thu"

        1 ->
            "Fri"

        2 ->
            "Sat"

        3 ->
            "Sun"

        4 ->
            "Mon"

        5 ->
            "Tue"

        _ ->
            "Wed"


monthName : Int -> String
monthName m =
    case m of
        1 ->
            "Jan"

        2 ->
            "Feb"

        3 ->
            "Mar"

        4 ->
            "Apr"

        5 ->
            "May"

        6 ->
            "Jun"

        7 ->
            "Jul"

        8 ->
            "Aug"

        9 ->
            "Sep"

        10 ->
            "Oct"

        11 ->
            "Nov"

        _ ->
            "Dec"
