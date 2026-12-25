module Atlas.Day exposing
    ( Day
    , Month
    , Range
    , add
    , chunk
    , compare
    , days
    , decoder
    , diff
    , encode
    , encodeMonth
    , encodeRange
    , epoch
    , firstOfMonth
    , fromInt
    , fromParts
    , fromString
    , inRange
    , monthDecoder
    , monthFromString
    , monthOf
    , monthToString
    , monthsIn
    , nextMonth
    , rangeDecoder
    , toInt
    , toParts
    , toString
    , weekday
    )

{-| Calendar days and months, independent of time zones and DST.

A `Day` is a plain calendar date ("2026-10-01"). Internally it counts days
since 1970-01-01, so arithmetic is exact.

-}

import Json.Decode as D
import Json.Encode as E


type Day
    = Day Int


type Month
    = Month Int Int


{-| Both ends included.
-}
type alias Range =
    { start : Day, end : Day }



-- DAYS


{-| 1970-01-01.
-}
epoch : Day
epoch =
    Day 0


fromParts : Int -> Int -> Int -> Maybe Day
fromParts y m d =
    if m < 1 || m > 12 || d < 1 || d > daysInMonth y m then
        Nothing

    else
        Just (Day (daysFromCivil y m d))


toParts : Day -> { year : Int, month : Int, day : Int }
toParts (Day n) =
    civilFromDays n


{-| "2026-10-01"
-}
fromString : String -> Maybe Day
fromString s =
    case String.split "-" s of
        [ y, m, d ] ->
            if String.length y == 4 && String.length m == 2 && String.length d == 2 then
                Maybe.map3 fromParts (String.toInt y) (String.toInt m) (String.toInt d)
                    |> Maybe.andThen identity

            else
                Nothing

        _ ->
            Nothing


toString : Day -> String
toString day =
    let
        p =
            toParts day
    in
    pad 4 p.year ++ "-" ++ pad 2 p.month ++ "-" ++ pad 2 p.day


add : Int -> Day -> Day
add n (Day d) =
    Day (d + n)


{-| Days from the first to the second.
-}
diff : Day -> Day -> Int
diff (Day a) (Day b) =
    b - a


compare : Day -> Day -> Order
compare (Day a) (Day b) =
    Basics.compare a b


{-| Back from `toInt`.
-}
fromInt : Int -> Day
fromInt =
    Day


{-| For use as a `Dict` key or for sorting.
-}
toInt : Day -> Int
toInt (Day n) =
    n


{-| 0 for Monday through 6 for Sunday. 1970-01-01 was a Thursday.
-}
weekday : Day -> Int
weekday (Day n) =
    modBy 7 (n + 3)


decoder : D.Decoder Day
decoder =
    D.string
        |> D.andThen
            (\s ->
                case fromString s of
                    Just day ->
                        D.succeed day

                    Nothing ->
                        D.fail ("Not a day: " ++ s)
            )


encode : Day -> E.Value
encode =
    toString >> E.string



-- MONTHS


monthOf : Day -> Month
monthOf day =
    let
        p =
            toParts day
    in
    Month p.year p.month


monthToString : Month -> String
monthToString (Month y m) =
    pad 4 y ++ "-" ++ pad 2 m


monthFromString : String -> Maybe Month
monthFromString s =
    fromString (s ++ "-01") |> Maybe.map monthOf


firstOfMonth : Month -> Day
firstOfMonth (Month y m) =
    Day (daysFromCivil y m 1)


nextMonth : Month -> Month
nextMonth (Month y m) =
    if m == 12 then
        Month (y + 1) 1

    else
        Month y (m + 1)


monthDecoder : D.Decoder Month
monthDecoder =
    D.string
        |> D.andThen
            (\s ->
                case monthFromString s of
                    Just month ->
                        D.succeed month

                    Nothing ->
                        D.fail ("Not a month: " ++ s)
            )


encodeMonth : Month -> E.Value
encodeMonth =
    monthToString >> E.string



-- RANGES


inRange : Range -> Day -> Bool
inRange range (Day d) =
    toInt range.start <= d && d <= toInt range.end


days : Range -> List Day
days range =
    List.range (toInt range.start) (toInt range.end) |> List.map Day


{-| Every month touched by the range, in order.
-}
monthsIn : Range -> List Month
monthsIn range =
    let
        last =
            monthOf range.end

        go month acc =
            if toInt (firstOfMonth month) > toInt range.end then
                List.reverse acc

            else if month == last then
                List.reverse (month :: acc)

            else
                go (nextMonth month) (month :: acc)
    in
    go (monthOf range.start) []


{-| Consecutive pieces of at most `size` days.
-}
chunk : Int -> Range -> List Range
chunk size range =
    let
        go start acc =
            if toInt start > toInt range.end then
                List.reverse acc

            else
                let
                    end =
                        Day (min (toInt start + size - 1) (toInt range.end))
                in
                go (add 1 end) ({ start = start, end = end } :: acc)
    in
    go range.start []


rangeDecoder : D.Decoder Range
rangeDecoder =
    D.map2 Range (D.field "start" decoder) (D.field "end" decoder)


encodeRange : Range -> E.Value
encodeRange range =
    E.object [ ( "start", encode range.start ), ( "end", encode range.end ) ]



-- CIVIL CALENDAR (Howard Hinnant's algorithms, for years from 0 on)


daysFromCivil : Int -> Int -> Int -> Int
daysFromCivil y0 m d =
    let
        y =
            if m <= 2 then
                y0 - 1

            else
                y0

        era =
            y // 400

        yoe =
            y - era * 400

        mp =
            if m > 2 then
                m - 3

            else
                m + 9

        doy =
            (153 * mp + 2) // 5 + d - 1

        doe =
            yoe * 365 + yoe // 4 - yoe // 100 + doy
    in
    era * 146097 + doe - 719468


civilFromDays : Int -> { year : Int, month : Int, day : Int }
civilFromDays n =
    let
        z =
            n + 719468

        era =
            z // 146097

        doe =
            z - era * 146097

        yoe =
            (doe - doe // 1460 + doe // 36524 - doe // 146096) // 365

        doy =
            doe - (365 * yoe + yoe // 4 - yoe // 100)

        mp =
            (5 * doy + 2) // 153

        d =
            doy - (153 * mp + 2) // 5 + 1

        m =
            if mp < 10 then
                mp + 3

            else
                mp - 9

        y =
            yoe + era * 400
    in
    { year =
        if m <= 2 then
            y + 1

        else
            y
    , month = m
    , day = d
    }


daysInMonth : Int -> Int -> Int
daysInMonth y m =
    case m of
        2 ->
            if (modBy 4 y == 0 && modBy 100 y /= 0) || modBy 400 y == 0 then
                29

            else
                28

        4 ->
            30

        6 ->
            30

        9 ->
            30

        11 ->
            30

        _ ->
            31


pad : Int -> Int -> String
pad width n =
    String.padLeft width '0' (String.fromInt n)
