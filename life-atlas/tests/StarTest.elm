module StarTest exposing (suite)

import Atlas.Star as Star
import Expect
import Test exposing (Test, describe, test)


suite : Test
suite =
    describe "The Gefühlsstern"
        [ test "a tap halfway out on every ray gives that ray" <|
            \_ ->
                List.indexedMap (\index _ -> Star.point (toFloat index) 60) Star.rays
                    |> List.map (\( x, y ) -> Star.spotAt x y)
                    |> Expect.equal (List.map (\name -> Star.Ray name 5) Star.rays)
        , test "the distance from the middle is the strength, 1 to 10" <|
            \_ ->
                List.map (Star.spotAt 0 << negate) [ 0, 22, 23, 62, 102, 107, 115 ]
                    |> Expect.equal [ Star.Middle, Star.Middle, Star.Ray "trauer" 1, Star.Ray "trauer" 5, Star.Ray "trauer" 10, Star.Ray "trauer" 10, Star.Name "trauer" ]
        , test "goes clockwise from the top" <|
            \_ ->
                [ Star.spotAt 62 0, Star.spotAt 0 62, Star.spotAt -62 0 ]
                    |> Expect.equal [ Star.Ray "freude" 5, Star.Ray "niedergeschlagenheit" 5, Star.Ray "ärger" 5 ]
        ]
